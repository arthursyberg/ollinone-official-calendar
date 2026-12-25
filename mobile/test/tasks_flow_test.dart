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

  testWidgets('Tasks can be toggled in Cover panel and created/completed/deleted in Tasks sheet', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1100, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);

    final tasks = <Map<String, dynamic>>[
      {
        'id': 'task-1',
        'title': 'Buy milk',
        'notes': '',
        'dueDate': null,
        'dueTime': null,
        'completed': false,
        'completedAt': null,
      },
    ];

    final mockHttp = MockClient((request) async {
      if (request.url.path == '/api/me') {
        return http.Response(
          jsonEncode({'sub': 'user-ana', 'username': 'ana', 'timeZone': 'UTC'}),
          200,
        );
      }
      if (request.url.path == '/api/calendars') {
        return http.Response(jsonEncode({'calendars': []}), 200);
      }
      if (request.url.path == '/api/occurrences') {
        return http.Response(jsonEncode({'occurrences': []}), 200);
      }
      if (request.method == 'GET' && request.url.path == '/api/tasks') {
        return http.Response(jsonEncode({'tasks': tasks}), 200);
      }
      if (request.method == 'POST' && request.url.path == '/api/tasks') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final created = {
          'id': 'task-2',
          'title': body['title'] ?? '',
          'notes': body['notes'] ?? '',
          'dueDate': body['dueDate'],
          'dueTime': null,
          'completed': false,
          'completedAt': null,
        };
        tasks.add(created);
        return http.Response(jsonEncode(created), 201);
      }
      if (request.method == 'PATCH' && request.url.path.startsWith('/api/tasks/')) {
        final id = request.url.pathSegments.last;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final idx = tasks.indexWhere((t) => t['id'] == id);
        if (idx == -1) return http.Response('not found', 404);
        tasks[idx] = {
          ...tasks[idx],
          if (body.containsKey('completed')) 'completed': body['completed'],
        };
        return http.Response(jsonEncode(tasks[idx]), 200);
      }
      if (request.method == 'DELETE' && request.url.path.startsWith('/api/tasks/')) {
        final id = request.url.pathSegments.last;
        tasks.removeWhere((t) => t['id'] == id);
        return http.Response('', 204);
      }
      return http.Response('not found', 404);
    });

    final tokenStore = MemoryTokenStore(makeSession());
    final oidc = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: HomeShell(
          session: makeSession(),
          oidcClient: oidc,
          themeController: themeController,
          initialDate: DateTime(2026, 12, 25),
          onSessionUpdated: (_) {},
          onDisconnected: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Cover panel shows TASKS section and Buy milk
    final cover = find.byKey(const Key('cover-panel-root'));
    expect(find.descendant(of: cover, matching: find.text('TASKS')), findsOneWidget);
    expect(find.descendant(of: cover, matching: find.text('Buy milk')), findsOneWidget);

    // Toggle task directly in Cover panel
    await tester.tap(find.byKey(const Key('cover-task-toggle-task-1')));
    await tester.pumpAndSettle();
    expect(tasks.first['completed'], isTrue);

    // Open Tasks sheet from Cover panel
    await tester.tap(find.byKey(const Key('cover-open-tasks')));
    await tester.pumpAndSettle();

    final sheet = find.byKey(const Key('tasks-sheet'));
    expect(sheet, findsOneWidget);

    // Create a new task in TasksSheet
    await tester.enterText(find.byKey(const Key('task-title-input')), 'Water plants');
    await tester.tap(find.byKey(const Key('task-add-button')));
    await tester.pumpAndSettle();

    expect(find.descendant(of: sheet, matching: find.text('Water plants')), findsOneWidget);

    // Delete task-1 from TasksSheet
    await tester.tap(find.byKey(const Key('task-delete-task-1')));
    await tester.pumpAndSettle();

    expect(find.descendant(of: sheet, matching: find.text('Buy milk')), findsNothing);
    expect(tasks.length, 1);
    expect(tasks.first['title'], 'Water plants');
  });
}
