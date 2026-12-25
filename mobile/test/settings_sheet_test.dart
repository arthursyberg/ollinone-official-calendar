import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/shell/cover_panel.dart';
import 'package:ollinone_calendar/shell/settings_sheet.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('Settings sheet opens from CoverPanel, switches System/Light/Dark immediately, and shows Hub status & Disconnect', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    var disconnected = false;

    await tester.pumpWidget(
      ListenableBuilder(
        listenable: themeController,
        builder: (context, _) {
          return MaterialApp(
            themeMode: themeController.mode,
            theme: StudioPaperTheme.themeData(Brightness.light),
            darkTheme: StudioPaperTheme.themeData(Brightness.dark),
            home: Scaffold(
              body: SizedBox(
                width: 280,
                child: CoverPanel(
                  selectedDate: DateTime(2026, 12, 25),
                  today: DateTime(2026, 12, 25),
                  calendars: const [],
                  themeController: themeController,
                  userName: 'Ana',
                  hubUrl: 'https://hub.example.com',
                  appUrl: 'https://calendar.hub.example.com',
                  isOffline: false,
                  onSelectDate: (_) {},
                  onToggleCalendar: (_) {},
                  onDisconnect: () => disconnected = true,
                ),
              ),
            ),
          );
        },
      ),
    );

    // Open Settings modal sheet from CoverPanel
    await tester.tap(find.text('Settings'));
    await tester.pumpAndSettle();

    expect(find.text('Appearance'), findsOneWidget);
    expect(find.text('https://hub.example.com'), findsOneWidget);
    expect(find.text('https://calendar.hub.example.com'), findsOneWidget);
    expect(
      find.descendant(
        of: find.byType(SettingsSheet),
        matching: find.text('Connected'),
      ),
      findsOneWidget,
    );

    // Switch to Dark -> updates ThemeController and persists immediately
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(themeController.mode, ThemeMode.dark);
    expect(prefs.getString(ThemeController.storageKey), 'dark');

    // Switch to Light
    await tester.tap(find.text('Light'));
    await tester.pumpAndSettle();
    expect(themeController.mode, ThemeMode.light);
    expect(prefs.getString(ThemeController.storageKey), 'light');

    // Switch back to System
    await tester.tap(find.text('System'));
    await tester.pumpAndSettle();
    expect(themeController.mode, ThemeMode.system);
    expect(prefs.getString(ThemeController.storageKey), isNull);

    // Tap Disconnect
    await tester.tap(find.text('Disconnect'));
    await tester.pumpAndSettle();
    expect(disconnected, isTrue);
  });
}
