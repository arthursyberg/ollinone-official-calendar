import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/views/day_grid_view.dart';

void main() {
  testWidgets('Overlapping timed events render side by side in DayGridView', (
    tester,
  ) async {
    final day = DateTime(2026, 12, 25);
    final start = DateTime(2026, 12, 25, 18, 30).toUtc().toIso8601String();
    final end = DateTime(2026, 12, 25, 19, 30).toUtc().toIso8601String();

    final occA = CalendarOccurrence(
      eventId: 'e1',
      calendarId: 'c1',
      title: 'Dinner',
      allDay: false,
      start: start,
      end: end,
      timeZone: 'UTC',
      endTimeZone: 'UTC',
      location: '',
      showAs: 'busy',
      visibility: 'default',
      kind: 'event',
      busyOnly: false,
    );
    final occB = CalendarOccurrence(
      eventId: 'e2',
      calendarId: 'c1',
      title: 'Call',
      allDay: false,
      start: start,
      end: end,
      timeZone: 'UTC',
      endTimeZone: 'UTC',
      location: '',
      showAs: 'busy',
      visibility: 'default',
      kind: 'event',
      busyOnly: false,
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: Scaffold(
          body: SizedBox(
            width: 390,
            height: 800,
            child: DayGridView(
              startDate: day,
              dayCount: 1,
              today: day,
              occurrences: [occA, occB],
              calendarColors: const {'c1': Color(0xFF2F45C8)},
            ),
          ),
        ),
      ),
    );

    final rectA = tester.getRect(find.text('Dinner'));
    final rectB = tester.getRect(find.text('Call'));

    expect(rectA.top, closeTo(rectB.top, 2.0));
    expect(rectA.right <= rectB.left || rectB.right <= rectA.left, isTrue);
  });
}
