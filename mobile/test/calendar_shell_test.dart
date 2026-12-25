import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/shell/cover_panel.dart';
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

  MockClient makeMockClient({DateTime? day}) {
    final target = day ?? DateTime.now();
    final startIso = DateTime(target.year, target.month, target.day, 10)
        .toUtc()
        .toIso8601String();
    final endIso = DateTime(target.year, target.month, target.day, 11)
        .toUtc()
        .toIso8601String();

    var familyHidden = false;

    return MockClient((request) async {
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
                'hidden': familyHidden,
                'role': 'owner',
              },
              {
                'id': 'cal-2',
                'name': 'Work',
                'color': '#5b8e7d',
                'description': '',
                'isDefault': false,
                'hidden': false,
                'role': 'owner',
              },
            ],
          }),
          200,
        );
      }
      if (request.method == 'PATCH' && request.url.path == '/api/calendars/cal-1') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        familyHidden = body['hidden'] as bool? ?? false;
        return http.Response(
          jsonEncode({
            'id': 'cal-1',
            'name': 'Family',
            'color': '#3d56d6',
            'description': '',
            'isDefault': true,
            'hidden': familyHidden,
            'role': 'owner',
          }),
          200,
        );
      }
      if (request.url.path == '/api/occurrences') {
        return http.Response(
          jsonEncode({
            'occurrences': [
              {
                'eventId': 'evt-1',
                'calendarId': 'cal-1',
                'title': 'Morning Coffee',
                'allDay': false,
                'start': startIso,
                'end': endIso,
                'timeZone': 'UTC',
                'endTimeZone': 'UTC',
                'location': 'Kitchen',
                'showAs': 'busy',
                'visibility': 'default',
                'kind': 'event',
              },
              {
                'eventId': 'evt-2',
                'calendarId': 'cal-2',
                'title': 'Design Review',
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
          }),
          200,
        );
      }
      return http.Response('not found', 404);
    });
  }

  testWidgets('Phone (< 900pt) uses Cover drawer, 4 views, and filters hidden calendars', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(412, 892);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    final session = makeSession();
    final tokenStore = MemoryTokenStore(session);
    final mockHttp = makeMockClient();
    final oidcClient = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: HomeShell(
          session: session,
          oidcClient: oidcClient,
          themeController: themeController,
          onSessionUpdated: (_) {},
          onDisconnected: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Phone layout: Cover drawer button present, permanent CoverPanel not visible yet.
    expect(find.byIcon(Icons.menu), findsOneWidget);
    expect(find.byType(CoverPanel), findsNothing);
    expect(find.text('Today'), findsOneWidget);

    // View switcher has Agenda, Day, 3-Day, Month (not Week or Year).
    expect(find.text('Agenda'), findsOneWidget);
    expect(find.text('Day'), findsOneWidget);
    expect(find.text('3-Day'), findsOneWidget);
    expect(find.text('Month'), findsOneWidget);
    expect(find.text('Week'), findsNothing);
    expect(find.text('Year'), findsNothing);

    // Both events visible initially.
    expect(find.text('Morning Coffee'), findsOneWidget);
    expect(find.text('Design Review'), findsOneWidget);

    // Open Cover drawer and toggle Family calendar off.
    await tester.tap(find.byIcon(Icons.menu));
    await tester.pumpAndSettle();
    expect(find.byType(CoverPanel), findsOneWidget);

    await tester.tap(find.text('Family'));
    await tester.pumpAndSettle();

    // Close drawer and verify Morning Coffee is filtered out, Design Review remains.
    Navigator.of(tester.element(find.byType(CoverPanel))).pop();
    await tester.pumpAndSettle();

    expect(find.text('Morning Coffee'), findsNothing);
    expect(find.text('Design Review'), findsOneWidget);
  });

  testWidgets('Tablet (>= 900pt) renders permanent 280pt Cover sidebar and all 6 views', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1100, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    final session = makeSession();
    final tokenStore = MemoryTokenStore(session);
    final mockHttp = makeMockClient();
    final oidcClient = OidcClient(httpClient: mockHttp, tokenStore: tokenStore);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: HomeShell(
          session: session,
          oidcClient: oidcClient,
          themeController: themeController,
          onSessionUpdated: (_) {},
          onDisconnected: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Permanent 280pt Cover sidebar, no drawer menu button.
    expect(find.byIcon(Icons.menu), findsNothing);
    final sidebar = tester.getSize(find.byType(CoverPanel));
    expect(sidebar.width, 280.0);

    // All 6 views available on tablet.
    for (final label in const ['Agenda', 'Day', '3-Day', 'Week', 'Month', 'Year']) {
      expect(find.text(label), findsOneWidget);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
  });
}
