import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

void main() {
  PairingSession makeSession({String accessToken = 'access-1'}) {
    return PairingSession(
      hubUrl: 'https://hub.example.com',
      appUrl: 'https://calendar.hub.example.com',
      accessToken: accessToken,
      refreshToken: 'refresh-1',
      expiresAt: DateTime.utc(2026, 12, 25, 12),
      tokenEndpoint: 'https://hub.example.com/oidc/token',
      userSub: 'user-ana',
      userName: 'Ana',
    );
  }

  test('CalendarApiClient fetches me, calendars, occurrences, and toggles visibility', () async {
    final tokenStore = MemoryTokenStore(makeSession());
    final requests = <http.Request>[];

    final mockHttp = MockClient((request) async {
      requests.add(request);
      expect(request.headers['authorization'], 'Bearer access-1');

      if (request.method == 'GET' && request.url.path == '/api/me') {
        return http.Response(
          jsonEncode({
            'sub': 'user-ana',
            'username': 'ana',
            'timeZone': 'America/New_York',
          }),
          200,
        );
      }
      if (request.method == 'GET' && request.url.path == '/api/calendars') {
        return http.Response(
          jsonEncode({
            'calendars': [
              {
                'id': 'cal-1',
                'name': 'Family',
                'color': '#3d56d6',
                'description': '',
                'isDefault': true,
                'hidden': false,
                'role': 'owner',
                'owner': {'sub': 'user-ana', 'username': 'ana'},
              },
            ],
          }),
          200,
        );
      }
      if (request.method == 'PATCH' && request.url.path == '/api/calendars/cal-1') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['hidden'], isTrue);
        return http.Response(
          jsonEncode({
            'id': 'cal-1',
            'name': 'Family',
            'color': '#3d56d6',
            'description': '',
            'isDefault': true,
            'hidden': true,
            'role': 'owner',
            'owner': {'sub': 'user-ana', 'username': 'ana'},
          }),
          200,
        );
      }
      if (request.method == 'GET' && request.url.path == '/api/occurrences') {
        expect(request.url.queryParameters['start'], '2026-12-25T00:00:00.000Z');
        expect(request.url.queryParameters['end'], '2026-12-26T00:00:00.000Z');
        expect(request.url.queryParameters['timeZone'], 'America/New_York');
        return http.Response(
          jsonEncode({
            'occurrences': [
              {
                'eventId': 'evt-1',
                'calendarId': 'cal-1',
                'title': 'Breakfast',
                'allDay': false,
                'start': '2026-12-25T13:00:00Z',
                'end': '2026-12-25T14:00:00Z',
                'timeZone': 'America/New_York',
                'endTimeZone': 'America/New_York',
                'location': 'Kitchen',
                'showAs': 'busy',
                'visibility': 'default',
                'kind': 'event',
              },
              {
                'eventId': '',
                'calendarId': 'cal-1',
                'title': '',
                'allDay': false,
                'start': '2026-12-25T15:00:00Z',
                'end': '2026-12-25T16:00:00Z',
                'timeZone': 'America/New_York',
                'endTimeZone': 'America/New_York',
                'location': '',
                'showAs': 'busy',
                'visibility': 'private',
                'kind': 'event',
                'busyOnly': true,
              },
            ],
          }),
          200,
        );
      }
      return http.Response('not found', 404);
    });

    final oidc = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);
    final api = CalendarApiClient(
      httpClient: mockHttp,
      oidcClient: oidc,
      tokenStore: tokenStore,
    );

    final me = await api.getMe();
    expect(me.sub, 'user-ana');
    expect(me.username, 'ana');
    expect(me.timeZone, 'America/New_York');

    final calendars = await api.listCalendars();
    expect(calendars, hasLength(1));
    expect(calendars.first.name, 'Family');
    expect(calendars.first.hidden, isFalse);

    final updated = await api.setCalendarHidden('cal-1', true);
    expect(updated.hidden, isTrue);

    final occurrences = await api.listOccurrences(
      start: DateTime.utc(2026, 12, 25),
      end: DateTime.utc(2026, 12, 26),
      timeZone: 'America/New_York',
    );
    expect(occurrences, hasLength(2));
    expect(occurrences.first.title, 'Breakfast');
    expect(occurrences.first.busyOnly, isFalse);
    expect(occurrences.last.busyOnly, isTrue);
  });

  test('CalendarApiClient refreshes bearer token on 401 and retries once', () async {
    final tokenStore = MemoryTokenStore(makeSession(accessToken: 'expired-token'));
    var meCalls = 0;

    final mockHttp = MockClient((request) async {
      if (request.url.toString() == 'https://hub.example.com/oidc/token') {
        return http.Response(
          jsonEncode({
            'access_token': 'fresh-token',
            'refresh_token': 'refresh-2',
            'expires_in': 900,
            'app_url': 'https://calendar-v2.hub.example.com',
          }),
          200,
        );
      }
      if (request.url.path == '/api/me') {
        meCalls++;
        if (request.headers['authorization'] == 'Bearer expired-token') {
          return http.Response('unauthorized', 401);
        }
        expect(request.headers['authorization'], 'Bearer fresh-token');
        expect(request.url.host, 'calendar-v2.hub.example.com');
        return http.Response(
          jsonEncode({'sub': 'user-ana', 'username': 'ana', 'timeZone': 'UTC'}),
          200,
        );
      }
      return http.Response('not found', 404);
    });

    final oidc = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);
    final api = CalendarApiClient(
      httpClient: mockHttp,
      oidcClient: oidc,
      tokenStore: tokenStore,
    );

    final me = await api.getMe();
    expect(me.username, 'ana');
    expect(meCalls, 2);
  });

  test('CalendarApiClient supports events CRUD with scope, quick-add, tasks, and people', () async {
    final tokenStore = MemoryTokenStore(makeSession());

    final mockHttp = MockClient((request) async {
      if (request.method == 'POST' && request.url.path == '/api/quick-add') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['text'], 'Lunch with Ben Fri 1pm at Bistro');
        return http.Response(
          jsonEncode({
            'title': 'Lunch with Ben',
            'allDay': false,
            'start': '2026-12-25T13:00:00Z',
            'end': '2026-12-25T14:00:00Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Bistro',
            'rrule': null,
            'guests': [
              {'name': 'Ben', 'sub': 'user-ben', 'username': 'ben'},
            ],
          }),
          200,
        );
      }

      if (request.method == 'POST' && request.url.path == '/api/events') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['title'], 'Lunch with Ben');
        expect(body['guests'], ['ben']);
        return http.Response(
          jsonEncode({
            'id': 'evt-9',
            'calendarId': 'cal-1',
            'title': 'Lunch with Ben',
            'allDay': false,
            'start': '2026-12-25T13:00:00Z',
            'end': '2026-12-25T14:00:00Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Bistro',
            'description': '',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': 'FREQ=WEEKLY',
            'guests': [
              {
                'sub': 'user-ben',
                'username': 'ben',
                'response': 'needsAction',
                'message': null,
                'proposal': null,
              },
            ],
          }),
          201,
        );
      }

      if (request.method == 'GET' && request.url.path == '/api/events/evt-9') {
        expect(request.url.queryParameters['occurrence'], '2026-12-25T13:00:00Z');
        return http.Response(
          jsonEncode({
            'id': 'evt-9',
            'calendarId': 'cal-1',
            'title': 'Lunch with Ben',
            'allDay': false,
            'start': '2026-12-25T13:00:00Z',
            'end': '2026-12-25T14:00:00Z',
            'originalStart': '2026-12-25T13:00:00Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Bistro',
            'description': 'Catch up',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': 'FREQ=WEEKLY',
            'guests': [],
          }),
          200,
        );
      }

      if (request.method == 'PATCH' && request.url.path == '/api/events/evt-9') {
        expect(request.url.queryParameters['occurrence'], '2026-12-25T13:00:00Z');
        expect(request.url.queryParameters['scope'], 'following');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['title'], 'Team Lunch');
        return http.Response(
          jsonEncode({
            'id': 'evt-10',
            'calendarId': 'cal-1',
            'title': 'Team Lunch',
            'allDay': false,
            'start': '2026-12-25T13:00:00Z',
            'end': '2026-12-25T14:00:00Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Bistro',
            'description': 'Catch up',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': 'FREQ=WEEKLY',
            'guests': [],
          }),
          200,
        );
      }

      if (request.method == 'DELETE' && request.url.path == '/api/events/evt-10') {
        expect(request.url.queryParameters['occurrence'], '2026-12-25T13:00:00Z');
        expect(request.url.queryParameters['scope'], 'all');
        return http.Response('', 204);
      }

      if (request.method == 'GET' && request.url.path == '/api/people') {
        expect(request.url.queryParameters['q'], 'be');
        return http.Response(
          jsonEncode({
            'people': [
              {'sub': 'user-ben', 'username': 'ben'},
            ],
          }),
          200,
        );
      }

      if (request.method == 'GET' && request.url.path == '/api/tasks') {
        return http.Response(
          jsonEncode({
            'tasks': [
              {
                'id': 'task-1',
                'title': 'Buy milk',
                'notes': '',
                'dueDate': null,
                'dueTime': null,
                'completed': false,
                'completedAt': null,
              },
            ],
          }),
          200,
        );
      }

      if (request.method == 'POST' && request.url.path == '/api/tasks') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['title'], 'Water plants');
        return http.Response(
          jsonEncode({
            'id': 'task-2',
            'title': 'Water plants',
            'notes': 'Balcony',
            'dueDate': '2026-12-26',
            'dueTime': null,
            'completed': false,
            'completedAt': null,
          }),
          201,
        );
      }

      if (request.method == 'PATCH' && request.url.path == '/api/tasks/task-1') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['completed'], isTrue);
        return http.Response(
          jsonEncode({
            'id': 'task-1',
            'title': 'Buy milk',
            'notes': '',
            'dueDate': null,
            'dueTime': null,
            'completed': true,
            'completedAt': '2026-12-25T10:00:00Z',
          }),
          200,
        );
      }

      if (request.method == 'DELETE' && request.url.path == '/api/tasks/task-2') {
        return http.Response('', 204);
      }

      return http.Response('not found', 404);
    });

    final oidc = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);
    final api = CalendarApiClient(
      httpClient: mockHttp,
      oidcClient: oidc,
      tokenStore: tokenStore,
    );

    final draft = await api.quickAdd('Lunch with Ben Fri 1pm at Bistro');
    expect(draft.title, 'Lunch with Ben');
    expect(draft.location, 'Bistro');
    expect(draft.guests.single.username, 'ben');

    final created = await api.createEvent(
      const EventInput(
        calendarId: 'cal-1',
        title: 'Lunch with Ben',
        allDay: false,
        start: '2026-12-25T13:00:00Z',
        end: '2026-12-25T14:00:00Z',
        timeZone: 'UTC',
        endTimeZone: 'UTC',
        location: 'Bistro',
        rrule: 'FREQ=WEEKLY',
        guests: ['ben'],
      ),
    );
    expect(created.id, 'evt-9');
    expect(created.guests.single.username, 'ben');

    final fetched = await api.getEvent('evt-9', occurrence: '2026-12-25T13:00:00Z');
    expect(fetched.description, 'Catch up');
    expect(fetched.originalStart, '2026-12-25T13:00:00Z');

    final updated = await api.updateEvent(
      'evt-9',
      const EventInput(title: 'Team Lunch'),
      occurrence: '2026-12-25T13:00:00Z',
      scope: EventScope.following,
    );
    expect(updated.id, 'evt-10');
    expect(updated.title, 'Team Lunch');

    await api.deleteEvent(
      'evt-10',
      occurrence: '2026-12-25T13:00:00Z',
      scope: EventScope.all,
    );

    final people = await api.searchPeople('be');
    expect(people.single.username, 'ben');

    final tasks = await api.listTasks();
    expect(tasks.single.title, 'Buy milk');

    final createdTask = await api.createTask(
      title: 'Water plants',
      notes: 'Balcony',
      dueDate: '2026-12-26',
    );
    expect(createdTask.id, 'task-2');

    final completedTask = await api.updateTask('task-1', completed: true);
    expect(completedTask.completed, isTrue);

    await api.deleteTask('task-2');
  });
}
