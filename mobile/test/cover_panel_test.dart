import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/shell/cover_panel.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('CoverPanel uses CoverTheme bg, displays brand mark, mini-month navigator, and calendar toggles', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);

    DateTime selectedDate = DateTime(2026, 12, 25);
    String? toggledCalendarId;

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
      CalendarInfo(
        id: 'cal-2',
        name: 'Holidays',
        colorHex: '#5b8e7d',
        description: '',
        isDefault: false,
        hidden: true,
        role: 'viewer',
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: Scaffold(
          body: SizedBox(
            width: 280,
            child: CoverPanel(
              selectedDate: selectedDate,
              today: DateTime(2026, 12, 25),
              calendars: calendars,
              themeController: themeController,
              userName: 'Ana',
              hubUrl: 'https://hub.example.com',
              appUrl: 'https://calendar.hub.example.com',
              onSelectDate: (d) => selectedDate = d,
              onToggleCalendar: (cal) => toggledCalendarId = cal.id,
              onDisconnect: () {},
            ),
          ),
        ),
      ),
    );

    // Uses CoverTheme background (#141A45)
    final coverBox = tester.widget<Container>(
      find.byKey(const Key('cover-panel-root')),
    );
    expect(coverBox.color, const Color(0xFF141A45));

    // Brand mark & greeting
    expect(find.byKey(const Key('brand-mark')), findsOneWidget);
    expect(find.text('Calendar'), findsOneWidget);
    expect(find.text('Ana'), findsOneWidget);

    // Mini-month navigator shows December 2026 and allows selecting a day
    expect(find.text('December 2026'), findsOneWidget);
    await tester.tap(find.text('15'));
    await tester.pump();
    expect(selectedDate, DateTime(2026, 12, 15));

    // Next month button advances mini-month to January 2027
    await tester.tap(find.byIcon(Icons.chevron_right));
    await tester.pump();
    expect(find.text('January 2027'), findsOneWidget);

    // Calendar list with color swatches and visibility toggles
    expect(find.text('Family'), findsOneWidget);
    expect(find.text('Holidays'), findsOneWidget);
    await tester.tap(find.text('Holidays'));
    await tester.pump();
    expect(toggledCalendarId, 'cal-2');

    // Paired Hub status in CoverPanel
    expect(find.byKey(const Key('cover-hub-status')), findsOneWidget);
    expect(find.text('hub.example.com'), findsOneWidget);
    expect(find.text('Connected'), findsOneWidget);
  });

  testWidgets('CoverPanel shows Offline Hub status when offline', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: Scaffold(
          body: SizedBox(
            width: 280,
            child: CoverPanel(
              selectedDate: DateTime(2026, 12, 25),
              today: DateTime(2026, 12, 25),
              calendars: const [],
              themeController: themeController,
              hubUrl: 'https://hub.example.com:8443',
              appUrl: 'https://calendar.hub.example.com',
              isOffline: true,
              onSelectDate: (_) {},
              onToggleCalendar: (_) {},
              onDisconnect: () {},
            ),
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('cover-hub-status')), findsOneWidget);
    expect(find.text('hub.example.com:8443'), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget);
  });
}
