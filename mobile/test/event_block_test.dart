import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/event_block.dart';

void main() {
  const sampleOccurrence = CalendarOccurrence(
    eventId: 'evt-1',
    calendarId: 'cal-1',
    title: 'Family Dinner',
    allDay: false,
    start: '2026-12-25T18:00:00Z',
    end: '2026-12-25T19:30:00Z',
    timeZone: 'UTC',
    endTimeZone: 'UTC',
    location: 'Dining Room',
    showAs: 'busy',
    visibility: 'default',
    kind: 'event',
  );

  testWidgets('EventBlock uses opaque OKLab 15% tint, 48% text mix, 3pt left edge in light mode', (
    tester,
  ) async {
    const calColor = Color(0xFF3D56D6);
    const paper = StudioPaperTheme.light;
    final expectedBg = mixOklab(calColor, paper.surface, 0.15);
    final expectedText = mixOklab(calColor, paper.ink, 0.48);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: const Scaffold(
          body: Center(
            child: EventBlock(
              occurrence: sampleOccurrence,
              calendarColor: calColor,
            ),
          ),
        ),
      ),
    );

    final clip = tester.widget<ClipRRect>(find.byType(ClipRRect));
    expect(clip.borderRadius, BorderRadius.circular(3.0));

    final container = tester.widget<Container>(
      find.descendant(
        of: find.byType(EventBlock),
        matching: find.byType(Container),
      ).first,
    );
    final decoration = container.decoration as BoxDecoration;
    expect(decoration.color, expectedBg);
    expect(decoration.color!.a, 1.0);
    final border = decoration.border as Border;
    expect(border.left.color, calColor);
    expect(border.left.width, 3.0);

    final titleWidget = tester.widget<Text>(find.text('Family Dinner'));
    expect(titleWidget.style?.color, expectedText);
  });

  testWidgets('EventBlock uses opaque OKLab 24% tint and 36% text mix in dark mode', (
    tester,
  ) async {
    const calColor = Color(0xFF5B8E7D);
    const paper = StudioPaperTheme.dark;
    final expectedBg = mixOklab(calColor, paper.surface, 0.24);
    final expectedText = mixOklab(calColor, paper.ink, 0.36);

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.dark),
        home: const Scaffold(
          body: Center(
            child: EventBlock(
              occurrence: sampleOccurrence,
              calendarColor: calColor,
            ),
          ),
        ),
      ),
    );

    final container = tester.widget<Container>(
      find.descendant(
        of: find.byType(EventBlock),
        matching: find.byType(Container),
      ).first,
    );
    final decoration = container.decoration as BoxDecoration;
    expect(decoration.color, expectedBg);
    expect(decoration.color!.a, 1.0);

    final titleWidget = tester.widget<Text>(find.text('Family Dinner'));
    expect(titleWidget.style?.color, expectedText);
  });

  testWidgets('EventBlock renders Busy label when busyOnly is true', (
    tester,
  ) async {
    const busyOccurrence = CalendarOccurrence(
      eventId: '',
      calendarId: 'cal-1',
      title: '',
      allDay: false,
      start: '2026-12-25T10:00:00Z',
      end: '2026-12-25T11:00:00Z',
      timeZone: 'UTC',
      endTimeZone: 'UTC',
      location: '',
      showAs: 'busy',
      visibility: 'private',
      kind: 'event',
      busyOnly: true,
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: const Scaffold(
          body: Center(
            child: EventBlock(
              occurrence: busyOccurrence,
              calendarColor: Color(0xFF3D56D6),
            ),
          ),
        ),
      ),
    );

    expect(find.text('Busy'), findsOneWidget);
  });
}
