import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/event_block.dart';
import 'package:ollinone_calendar/widgets/today_marker.dart';

/// Shared time-grid view supporting Day (1), 3-Day (3), and Week (7) columns.
class DayGridView extends StatelessWidget {
  const DayGridView({
    super.key,
    required this.startDate,
    required this.dayCount,
    required this.today,
    required this.occurrences,
    required this.calendarColors,
    this.onTapOccurrence,
  });

  final DateTime startDate;
  final int dayCount;
  final DateTime today;
  final List<CalendarOccurrence> occurrences;
  final Map<String, Color> calendarColors;
  final ValueChanged<CalendarOccurrence>? onTapOccurrence;

  static const double _hourHeight = 52.0;
  static const double _gutterWidth = 52.0;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final days = List.generate(
      dayCount,
      (i) => DateTime(startDate.year, startDate.month, startDate.day + i),
    );

    final allDayByCol = <List<CalendarOccurrence>>[];
    final timedByCol = <List<CalendarOccurrence>>[];
    var maxAllDay = 0;

    for (final day in days) {
      final forDay = occurrences
          .where((o) => occurrenceFallsOnDay(o, day))
          .toList();
      final allDay = forDay.where((o) => o.allDay).toList();
      final timed = forDay.where((o) => !o.allDay).toList();
      allDayByCol.add(allDay);
      timedByCol.add(timed);
      if (allDay.length > maxAllDay) maxAllDay = allDay.length;
    }

    return Container(
      color: paper.surface,
      child: Column(
        children: [
          // Day column headers
          Container(
            decoration: BoxDecoration(
              color: paper.surface,
              border: Border(bottom: BorderSide(color: paper.line)),
            ),
            child: Row(
              children: [
                const SizedBox(width: _gutterWidth),
                for (final day in days)
                  Expanded(
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      decoration: BoxDecoration(
                        border: Border(left: BorderSide(color: paper.line)),
                      ),
                      child: Column(
                        children: [
                          Text(
                            weekdayShortNames[day.weekday - 1],
                            style: TextStyle(
                              color: isSameDay(day, today)
                                  ? paper.todayInk
                                  : paper.ink3,
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 2),
                          TodayMarker(
                            label: '${day.day}',
                            isToday: isSameDay(day, today),
                            fontSize: 18,
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),

          // All-day strip if any all-day events exist
          if (maxAllDay > 0)
            Container(
              decoration: BoxDecoration(
                color: paper.surface2,
                border: Border(bottom: BorderSide(color: paper.line)),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    width: _gutterWidth,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 6,
                      ),
                      child: Text(
                        'All day',
                        style: TextStyle(color: paper.ink3, fontSize: 10.5),
                      ),
                    ),
                  ),
                  for (var col = 0; col < days.length; col++)
                    Expanded(
                      child: Container(
                        padding: const EdgeInsets.all(3),
                        decoration: BoxDecoration(
                          border: Border(left: BorderSide(color: paper.line)),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            for (final o in allDayByCol[col]) ...[
                              EventBlock(
                                occurrence: o,
                                calendarColor:
                                    calendarColors[o.calendarId] ?? paper.accent,
                                compact: true,
                                onTap: onTapOccurrence != null
                                    ? () => onTapOccurrence!(o)
                                    : null,
                              ),
                              const SizedBox(height: 2),
                            ],
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),

          // 24-hour scrollable time grid
          Expanded(
            child: SingleChildScrollView(
              child: SizedBox(
                height: _hourHeight * 24,
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // Time gutter
                    SizedBox(
                      width: _gutterWidth,
                      child: Column(
                        children: [
                          for (var h = 0; h < 24; h++)
                            SizedBox(
                              height: _hourHeight,
                              child: Align(
                                alignment: Alignment.topRight,
                                child: Padding(
                                  padding: const EdgeInsets.only(
                                    right: 8,
                                    top: 2,
                                  ),
                                  child: Text(
                                    h == 0
                                        ? ''
                                        : '${h.toString().padLeft(2, '0')}:00',
                                    style: TextStyle(
                                      color: paper.ink3,
                                      fontSize: 11,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),

                    // Day columns with hourly Hairline rules and timed EventBlocks
                    for (var col = 0; col < days.length; col++)
                      Expanded(
                        child: Container(
                          decoration: BoxDecoration(
                            border: Border(left: BorderSide(color: paper.line)),
                          ),
                          child: Stack(
                            children: [
                              Column(
                                children: [
                                  for (var h = 0; h < 24; h++)
                                    Container(
                                      height: _hourHeight,
                                      decoration: BoxDecoration(
                                        border: Border(
                                          bottom: BorderSide(color: paper.line),
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                              for (final o in timedByCol[col])
                                _positionedEvent(days[col], o, paper),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _positionedEvent(
    DateTime day,
    CalendarOccurrence o,
    StudioPaperTheme paper,
  ) {
    final dayStart = dateOnly(day);
    final dayEnd = DateTime(day.year, day.month, day.day + 1);
    final start = o.startDateTime?.toLocal() ?? dayStart;
    final end = o.endDateTime?.toLocal() ?? start.add(const Duration(hours: 1));

    final clampedStart = start.isBefore(dayStart) ? dayStart : start;
    final clampedEnd = end.isAfter(dayEnd) ? dayEnd : end;

    final startMinutes = clampedStart.difference(dayStart).inMinutes;
    final durationMinutes = math.max(
      25,
      clampedEnd.difference(clampedStart).inMinutes,
    );

    final top = (startMinutes / 60.0) * _hourHeight;
    final height = math.max(24.0, (durationMinutes / 60.0) * _hourHeight);

    return Positioned(
      top: top,
      left: 2,
      right: 2,
      height: height,
      child: EventBlock(
        occurrence: o,
        calendarColor: calendarColors[o.calendarId] ?? paper.accent,
        timeLabel: formatOccurrenceTimeLabel(o),
        compact: height < 36,
        onTap: onTapOccurrence != null ? () => onTapOccurrence!(o) : null,
      ),
    );
  }
}
