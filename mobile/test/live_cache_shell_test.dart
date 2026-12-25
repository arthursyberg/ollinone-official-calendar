import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart' as http_testing;
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/cache/read_cache.dart';
import 'package:ollinone_calendar/live/live_updates_client.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/sheets/event_details_sheet.dart';
import 'package:ollinone_calendar/sheets/event_editor_sheet.dart';
import 'package:ollinone_calendar/sheets/tasks_sheet.dart';
import 'package:ollinone_calendar/shell/home_shell.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _OfflineHttpClient extends http.BaseClient {
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    throw http.ClientException('Network unreachable', request.url);
  }
}

class _SseAndApiHttpClient extends http.BaseClient {
  _SseAndApiHttpClient({required this.today});

  final DateTime today;
  int version = 1;
  int tasksFetches = 0;
  int sseConnections = 0;
  final List<StreamController<List<int>>> sseControllers = [];

  void pushSse(String event, String data) {
    if (sseControllers.isEmpty) return;
    final ctrl = sseControllers.last;
    if (!ctrl.isClosed) {
      ctrl.add(utf8.encode('event: $event\ndata: $data\n\n'));
    }
  }

  Future<void> closeAll() async {
    for (final c in sseControllers) {
      if (!c.isClosed) await c.close();
    }
  }

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final path = request.url.path;
    if (path == '/api/updates') {
      sseConnections++;
      final ctrl = StreamController<List<int>>();
      sseControllers.add(ctrl);
      return http.StreamedResponse(
        ctrl.stream,
        200,
        headers: const {'content-type': 'text/event-stream'},
      );
    }

    String body = '{}';
    if (path == '/api/me') {
      body = jsonEncode({'sub': 'user-ana', 'username': 'ana', 'timeZone': 'UTC'});
    } else if (path == '/api/calendars') {
      body = jsonEncode({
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
      });
    } else if (path == '/api/occurrences') {
      final startIso = DateTime.utc(today.year, today.month, today.day, 10).toIso8601String();
      final endIso = DateTime.utc(today.year, today.month, today.day, 11).toIso8601String();
      body = jsonEncode({
        'occurrences': [
          {
            'eventId': 'evt-1',
            'calendarId': 'cal-1',
            'title': version == 1 ? 'Initial Event' : 'Updated Event',
            'allDay': false,
            'start': startIso,
            'end': endIso,
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': '',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
          },
        ],
      });
    } else if (path == '/api/tasks') {
      tasksFetches++;
      body = jsonEncode({
        'tasks': [
          {
            'id': 'task-1',
            'title': version == 1 ? 'Initial Task' : 'Updated Task',
            'notes': '',
            'dueDate': null,
            'dueTime': null,
            'completed': false,
            'completedAt': null,
          },
        ],
      });
    }

    return http.StreamedResponse(
      Stream<List<int>>.value(utf8.encode(body)),
      200,
      headers: const {'content-type': 'application/json'},
    );
  }
}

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

  testWidgets('Offline cold-start hydrates from ReadCache and shows Offline Read-only banner', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    final cache = ReadCache(prefs);
    final today = DateTime(2026, 12, 25);

    await cache.write(
      cacheKey: 'user-ana',
      snapshot: ReadCacheSnapshot(
        me: const MeProfile(sub: 'user-ana', username: 'ana', timeZone: 'UTC'),
        calendars: const [
          CalendarInfo(
            id: 'cal-1',
            name: 'Family',
            colorHex: '#3d56d6',
            description: '',
            isDefault: true,
            hidden: false,
            role: 'owner',
          ),
        ],
        occurrences: [
          CalendarOccurrence(
            eventId: 'evt-cached',
            calendarId: 'cal-1',
            title: 'Cached Holiday Brunch',
            allDay: false,
            start: DateTime.utc(2026, 12, 25, 10).toIso8601String(),
            end: DateTime.utc(2026, 12, 25, 11).toIso8601String(),
            timeZone: 'UTC',
            endTimeZone: 'UTC',
            location: 'Home',
            showAs: 'busy',
            visibility: 'default',
            kind: 'event',
          ),
        ],
        tasks: const [
          CalendarTask(
            id: 'task-1',
            title: 'Cached Task',
            notes: '',
            dueDate: '2026-12-25',
            dueTime: null,
            completed: false,
            completedAt: null,
          ),
        ],
      ),
    );

    final session = makeSession();
    final tokenStore = MemoryTokenStore(session);
    final offlineHttp = _OfflineHttpClient();
    final oidcClient = OidcClient(httpClient: offlineHttp, tokenStore: tokenStore);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: HomeShell(
          session: session,
          oidcClient: oidcClient,
          themeController: themeController,
          readCache: cache,
          initialDate: today,
          onSessionUpdated: (_) {},
          onDisconnected: (_) {},
        ),
      ),
    );

    // Immediately hydrated before network finishes
    expect(find.text('Cached Holiday Brunch'), findsOneWidget);

    await tester.pumpAndSettle();

    // Offline read-only indicator is visible and cached event remains readable
    expect(find.byKey(const Key('offline-banner')), findsOneWidget);
    expect(find.text('Offline · Read-only'), findsOneWidget);
    expect(find.text('Cached Holiday Brunch'), findsOneWidget);

    // New event button is disabled when offline
    final newEventInk = tester.widget<InkWell>(
      find.descendant(
        of: find.byKey(const Key('new-event-button')),
        matching: find.byType(InkWell),
      ),
    );
    expect(newEventInk.onTap, isNull);
    await tester.tap(find.byKey(const Key('new-event-button')));
    await tester.pumpAndSettle();
    expect(find.byType(EventEditorSheet), findsNothing);
  });

  testWidgets('Offline disables write actions in EventDetailsSheet and TasksSheet', (
    tester,
  ) async {
    final session = makeSession();
    final tokenStore = MemoryTokenStore(session);
    final mockHttp = http_testing.MockClient((request) async {
      if (request.url.path == '/api/events/evt-1') {
        return http.Response(
          jsonEncode({
            'id': 'evt-1',
            'calendarId': 'cal-1',
            'title': 'Team Sync',
            'allDay': false,
            'start': '2026-12-25T10:00:00.000Z',
            'end': '2026-12-25T11:00:00.000Z',
            'timeZone': 'UTC',
            'endTimeZone': 'UTC',
            'location': '',
            'description': '',
            'showAs': 'busy',
            'visibility': 'default',
            'kind': 'event',
            'rrule': null,
            'guests': [],
            'invitation': {'status': 'needsAction', 'response': 'needsAction'},
          }),
          200,
        );
      }
      return http.Response('not found', 404);
    });
    final oidcClient = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);
    final api = CalendarApiClient(
      httpClient: mockHttp,
      oidcClient: oidcClient,
      tokenStore: tokenStore,
      onSessionRefreshed: (_) {},
    );

    const occ = CalendarOccurrence(
      eventId: 'evt-1',
      calendarId: 'cal-1',
      title: 'Team Sync',
      allDay: false,
      start: '2026-12-25T10:00:00.000Z',
      end: '2026-12-25T11:00:00.000Z',
      timeZone: 'UTC',
      endTimeZone: 'UTC',
      location: '',
      showAs: 'busy',
      visibility: 'default',
      kind: 'event',
    );
    const calendars = [
      CalendarInfo(
        id: 'cal-1',
        name: 'Family',
        colorHex: '#3d56d6',
        description: '',
        isDefault: true,
        hidden: false,
        role: 'owner',
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: Scaffold(
          body: EventDetailsSheet(
            api: api,
            occurrence: occ,
            calendars: calendars,
            defaultTimeZone: 'UTC',
            isOffline: true,
            onChanged: () {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final editBtn = tester.widget<ElevatedButton>(
      find.byKey(const Key('event-details-edit')),
    );
    expect(editBtn.onPressed, isNull);
    final deleteBtn = tester.widget<OutlinedButton>(
      find.byKey(const Key('event-details-delete')),
    );
    expect(deleteBtn.onPressed, isNull);
    final rsvpYes = tester.widget<OutlinedButton>(
      find.widgetWithText(OutlinedButton, 'Yes'),
    );
    expect(rsvpYes.onPressed, isNull);

    // TasksSheet offline read-only
    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: Scaffold(
          body: TasksSheet(
            api: api,
            isOffline: true,
            initialTasks: const [
              CalendarTask(
                id: 'task-1',
                title: 'Cached Task',
                notes: '',
                dueDate: null,
                dueTime: null,
                completed: false,
                completedAt: null,
              ),
            ],
            onTasksChanged: (_) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final taskInput = tester.widget<TextField>(
      find.byKey(const Key('task-title-input')),
    );
    expect(taskInput.enabled, isFalse);
    final addBtn = tester.widget<ElevatedButton>(
      find.byKey(const Key('task-add-button')),
    );
    expect(addBtn.onPressed, isNull);
    final toggleInk = tester.widget<InkWell>(
      find.byKey(const Key('task-toggle-task-1')),
    );
    expect(toggleInk.onTap, isNull);
    final deleteTaskBtn = tester.widget<IconButton>(
      find.byKey(const Key('task-delete-task-1')),
    );
    expect(deleteTaskBtn.onPressed, isNull);
  });

  testWidgets('SSE change notification triggers silent refresh and lifecycle pause/resume reconnects', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    final cache = ReadCache(prefs);
    final today = DateTime(2026, 12, 25);

    final session = makeSession();
    final tokenStore = MemoryTokenStore(session);
    final fakeHttp = _SseAndApiHttpClient(today: today);
    final oidcClient = OidcClient(httpClient: fakeHttp, tokenStore: tokenStore);

    late LiveUpdatesClient liveClient;

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: HomeShell(
          session: session,
          oidcClient: oidcClient,
          themeController: themeController,
          readCache: cache,
          initialDate: today,
          liveClientBuilder: (onRefresh) {
            liveClient = LiveUpdatesClient(
              httpClient: fakeHttp,
              oidcClient: oidcClient,
              tokenStore: tokenStore,
              settleDelay: const Duration(milliseconds: 10),
              reconnectDelay: const Duration(milliseconds: 50),
              onRefresh: onRefresh,
            );
            return liveClient;
          },
          onSessionUpdated: (_) {},
          onDisconnected: (_) {},
        ),
      ),
    );

    await tester.pumpAndSettle();
    expect(find.text('Initial Event'), findsOneWidget);
    expect(fakeHttp.sseConnections, 1);
    final initialTaskFetches = fakeHttp.tasksFetches;

    // Server updates data and emits SSE change
    fakeHttp.version = 2;
    fakeHttp.pushSse('change', '{"calendarId":"cal-1"}');
    await tester.pump(const Duration(milliseconds: 30));
    await tester.pumpAndSettle();

    expect(find.text('Updated Event'), findsOneWidget);
    expect(fakeHttp.tasksFetches, greaterThan(initialTaskFetches));

    // Lifecycle pause closes SSE; resume reconnects
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump(const Duration(milliseconds: 20));

    expect(fakeHttp.sseConnections, 2);

    await tester.pumpWidget(const SizedBox.shrink());
    unawaited(fakeHttp.closeAll());
  });
}
