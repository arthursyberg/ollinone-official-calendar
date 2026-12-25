import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/shell/home_shell.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  PairingSession makeSession() {
    return PairingSession(
      hubUrl: 'https://hub.example.com',
      appUrl: 'https://calendar.hub.example.com',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: DateTime.utc(2026, 12, 25, 12),
      tokenEndpoint: 'https://hub.example.com/oidc/token',
      userSub: 'user-ana',
      userName: 'Ana',
    );
  }

  Widget wrapHome({
    required MockClient mockHttp,
    required ThemeController themeController,
    DateTime? initialDate,
  }) {
    final tokenStore = MemoryTokenStore(makeSession());
    final oidc = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);
    return MaterialApp(
      theme: StudioPaperTheme.themeData(Brightness.light),
      home: HomeShell(
        session: makeSession(),
        oidcClient: oidc,
        themeController: themeController,
        initialDate: initialDate ?? DateTime(2026, 12, 25),
        onSessionUpdated: (_) {},
        onDisconnected: (_) {},
      ),
    );
  }

  testWidgets('New Event Marker button styling and Event Editor create with Quick Add and More options', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);

    final occurrences = <Map<String, dynamic>>[];
    Map<String, dynamic>? createdPayload;

    final mockHttp = MockClient((request) async {
      if (request.url.path == '/api/me') {
        return http.Response(
          jsonEncode({'sub': 'user-ana', 'username': 'ana', 'timeZone': 'UTC'}),
          200,
        );
      }
      if (request.url.path == '/api/calendars') {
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
              },
            ],
          }),
          200,
        );
      }
      if (request.url.path == '/api/occurrences') {
        return http.Response(jsonEncode({'occurrences': occurrences}), 200);
      }
      if (request.url.path == '/api/tasks') {
        return http.Response(jsonEncode({'tasks': []}), 200);
      }
      if (request.method == 'POST' && request.url.path == '/api/quick-add') {
        return http.Response(
          jsonEncode({
            'title': 'Lunch with Ben',
            'allDay': false,
            'start': '2026-12-25T13:00:00.000Z',
            'end': '2026-12-25T14:00:00.000Z',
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
        createdPayload = jsonDecode(request.body) as Map<String, dynamic>;
        occurrences.add({
          'eventId': 'evt-new',
          'calendarId': 'cal-1',
          'title': createdPayload!['title'],
          'allDay': false,
          'start': '2026-12-25T13:00:00.000Z',
          'end': '2026-12-25T14:00:00.000Z',
          'timeZone': 'UTC',
          'endTimeZone': 'UTC',
          'location': createdPayload!['location'] ?? '',
          'showAs': createdPayload!['showAs'] ?? 'busy',
          'visibility': createdPayload!['visibility'] ?? 'default',
          'kind': createdPayload!['kind'] ?? 'event',
        });
        return http.Response(
          jsonEncode({
            'id': 'evt-new',
            'calendarId': 'cal-1',
            'title': createdPayload!['title'],
            'allDay': false,
            'start': '2026-12-25T13:00:00.000Z',
            'end': '2026-12-25T14:00:00.000Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': createdPayload!['location'] ?? '',
            'description': '',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': null,
            'guests': [],
          }),
          201,
        );
      }
      return http.Response('not found', 404);
    });

    await tester.pumpWidget(
      wrapHome(mockHttp: mockHttp, themeController: themeController),
    );
    await tester.pumpAndSettle();

    // Verify bottom-right New Event Marker button styling (no circular/pill FAB)
    expect(find.byType(FloatingActionButton), findsNothing);
    final newEventBtnFinder = find.byKey(const Key('new-event-button'));
    expect(newEventBtnFinder, findsOneWidget);
    final btnMaterial = tester.widget<Material>(newEventBtnFinder);
    expect(btnMaterial.color, const Color(0xFFFFE14D));
    expect(btnMaterial.elevation, 0);
    final shape = btnMaterial.shape as RoundedRectangleBorder;
    expect(shape.borderRadius, BorderRadius.circular(8.0));
    expect(find.text('New event'), findsOneWidget);

    // Open Event Editor
    await tester.tap(newEventBtnFinder);
    await tester.pumpAndSettle();

    // More options is collapsed by default
    expect(find.text('More options'), findsOneWidget);
    expect(find.text('Show as'), findsNothing);
    expect(find.text('Visibility'), findsNothing);

    // Use Quick Add
    await tester.enterText(
      find.byKey(const Key('quick-add-input')),
      'Lunch with Ben Fri 1pm at Bistro',
    );
    await tester.tap(find.byKey(const Key('quick-add-parse')));
    await tester.pumpAndSettle();

    // Title & Location populated
    final titleField = tester.widget<TextField>(
      find.byKey(const Key('event-title-input')),
    );
    expect(titleField.controller?.text, 'Lunch with Ben');
    final locationField = tester.widget<TextField>(
      find.byKey(const Key('event-location-input')),
    );
    expect(locationField.controller?.text, 'Bistro');

    // Expand More options and choose Weekly repeat
    await tester.ensureVisible(find.text('More options'));
    await tester.tap(find.text('More options'));
    await tester.pumpAndSettle();
    expect(find.text('Show as'), findsOneWidget);
    expect(find.text('Visibility'), findsOneWidget);
    expect(find.text('ben'), findsOneWidget);

    final repeatField = find.byKey(const Key('event-repeat-select'));
    await tester.ensureVisible(repeatField);
    await tester.tap(repeatField);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Weekly').last);
    await tester.pumpAndSettle();

    // Save event
    await tester.tap(find.byKey(const Key('event-save-button')));
    await tester.pumpAndSettle();

    expect(createdPayload, isNotNull);
    expect(createdPayload!['title'], 'Lunch with Ben');
    expect(createdPayload!['guests'], ['ben']);
    expect(createdPayload!['rrule'], 'FREQ=WEEKLY');
    expect(find.text('Lunch with Ben'), findsOneWidget);
  });

  testWidgets('Event Details sheet, repeating scope prompt, edit, and delete', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);

    var eventTitle = 'Weekly Sync';
    var deleted = false;
    String? lastPatchScope;
    String? lastDeleteScope;

    final mockHttp = MockClient((request) async {
      if (request.url.path == '/api/me') {
        return http.Response(
          jsonEncode({'sub': 'user-ana', 'username': 'ana', 'timeZone': 'UTC'}),
          200,
        );
      }
      if (request.url.path == '/api/calendars') {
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
              },
            ],
          }),
          200,
        );
      }
      if (request.url.path == '/api/occurrences') {
        return http.Response(
          jsonEncode({
            'occurrences': deleted
                ? []
                : [
                    {
                      'eventId': 'evt-rep',
                      'calendarId': 'cal-1',
                      'title': eventTitle,
                      'allDay': false,
                      'start': '2026-12-25T10:00:00.000Z',
                      'end': '2026-12-25T11:00:00.000Z',
                      'originalStart': '2026-12-25T10:00:00.000Z',
                      'timeZone': 'UTC',
                      'endTimeZone': 'UTC',
                      'location': 'Room A',
                      'showAs': 'busy',
                      'visibility': 'default',
                      'kind': 'event',
                    },
                  ],
          }),
          200,
        );
      }
      if (request.url.path == '/api/tasks') {
        return http.Response(jsonEncode({'tasks': []}), 200);
      }
      if (request.method == 'GET' && request.url.path == '/api/events/evt-rep') {
        return http.Response(
          jsonEncode({
            'id': 'evt-rep',
            'calendarId': 'cal-1',
            'title': eventTitle,
            'allDay': false,
            'start': '2026-12-25T10:00:00.000Z',
            'end': '2026-12-25T11:00:00.000Z',
            'originalStart': '2026-12-25T10:00:00.000Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Room A',
            'description': 'Agenda notes',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': 'FREQ=WEEKLY',
            'guests': [],
          }),
          200,
        );
      }
      if (request.method == 'PATCH' && request.url.path == '/api/events/evt-rep') {
        lastPatchScope = request.url.queryParameters['scope'];
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        eventTitle = body['title'] as String? ?? eventTitle;
        return http.Response(
          jsonEncode({
            'id': 'evt-rep',
            'calendarId': 'cal-1',
            'title': eventTitle,
            'allDay': false,
            'start': '2026-12-25T10:00:00.000Z',
            'end': '2026-12-25T11:00:00.000Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': 'Room A',
            'description': 'Agenda notes',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': 'FREQ=WEEKLY',
            'guests': [],
          }),
          200,
        );
      }
      if (request.method == 'DELETE' && request.url.path == '/api/events/evt-rep') {
        lastDeleteScope = request.url.queryParameters['scope'];
        deleted = true;
        return http.Response('', 204);
      }
      return http.Response('not found', 404);
    });

    await tester.pumpWidget(
      wrapHome(mockHttp: mockHttp, themeController: themeController),
    );
    await tester.pumpAndSettle();

    // Tap the event to open Event Details sheet
    await tester.tap(find.text('Weekly Sync'));
    await tester.pumpAndSettle();

    final sheet = find.byKey(const Key('event-details-sheet'));
    expect(sheet, findsOneWidget);
    expect(find.descendant(of: sheet, matching: find.text('Room A')), findsOneWidget);
    expect(find.descendant(of: sheet, matching: find.text('Agenda notes')), findsOneWidget);

    // Edit repeating event -> prompts for scope
    await tester.tap(find.byKey(const Key('event-details-edit')));
    await tester.pumpAndSettle();

    expect(find.text('This event'), findsOneWidget);
    expect(find.text('This and following events'), findsOneWidget);
    expect(find.text('All events'), findsOneWidget);

    await tester.tap(find.text('This and following events'));
    await tester.pumpAndSettle();

    // Now in Event Editor sheet
    await tester.enterText(
      find.byKey(const Key('event-title-input')),
      'Updated Sync',
    );
    await tester.tap(find.byKey(const Key('event-save-button')));
    await tester.pumpAndSettle();

    expect(lastPatchScope, 'following');
    expect(find.text('Updated Sync'), findsOneWidget);

    // Tap updated event -> Delete -> prompts for scope -> All events
    await tester.tap(find.text('Updated Sync'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('event-details-delete')));
    await tester.pumpAndSettle();

    await tester.tap(find.text('All events'));
    await tester.pumpAndSettle();

    expect(lastDeleteScope, 'all');
    expect(find.text('Updated Sync'), findsNothing);
  });
}
