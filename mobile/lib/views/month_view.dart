import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/event_block.dart';
import 'package:ollinone_calendar/widgets/today_marker.dart';

/// 7-column Month grid view with Hairline rules, TodayMarker, and compact EventBlocks.
class MonthView extends StatelessWidget {
  const MonthView({
    super.key,
    required this.selectedDate,
    required this.today,
    required this.occurrences,
    required this.calendarColors,
    required this.onSelectDate,
    this.onTapOccurrence,
  });

  final DateTime selectedDate;
  final DateTime today;
  final List<CalendarOccurrence> occurrences;
  final Map<String, Color> calendarColors;
  final ValueChanged<DateTime> onSelectDate;
  final ValueChanged<CalendarOccurrence>? onTapOccurrence;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final days = monthGridDays(selectedDate.year, selectedDate.month);

    return Container(
      color: paper.surface,
      child: Column(
        children: [
          // Weekday header row
          Container(
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: paper.line)),
            ),
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(
              children: [
                for (final wd in weekdayShortNames)
                  Expanded(
                    child: Center(
                      child: Text(
                        wd,
                        style: TextStyle(
                          color: paper.ink3,
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),

          // 6 week rows
          Expanded(
            child: Column(
              children: [
                for (var week = 0; week < 6; week++)
                  Expanded(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (var col = 0; col < 7; col++)
                          Expanded(
                            child: _MonthDayCell(
                              day: days[week * 7 + col],
                              inMonth: days[week * 7 + col].month ==
                                  selectedDate.month,
                              isToday: isSameDay(days[week * 7 + col], today),
                              isSelected: isSameDay(
                                days[week * 7 + col],
                                selectedDate,
                              ),
                              events: occurrences
                                  .where(
                                    (o) => occurrenceFallsOnDay(
                                      o,
                                      days[week * 7 + col],
                                    ),
                                  )
                                  .toList(),
                              calendarColors: calendarColors,
                              onTap: () => onSelectDate(days[week * 7 + col]),
                              onTapOccurrence: onTapOccurrence,
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _MonthDayCell extends StatelessWidget {
  const _MonthDayCell({
    required this.day,
    required this.inMonth,
    required this.isToday,
    required this.isSelected,
    required this.events,
    required this.calendarColors,
    required this.onTap,
    this.onTapOccurrence,
  });

  final DateTime day;
  final bool inMonth;
  final bool isToday;
  final bool isSelected;
  final List<CalendarOccurrence> events;
  final Map<String, Color> calendarColors;
  final VoidCallback onTap;
  final ValueChanged<CalendarOccurrence>? onTapOccurrence;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final bg = isSelected
        ? paper.accentTint
        : (inMonth ? paper.surface : paper.surface2);

    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: bg,
          border: Border(
            right: BorderSide(color: paper.line),
            bottom: BorderSide(color: paper.line),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Align(
              alignment: Alignment.topLeft,
              child: TodayMarker(
                label: '${day.day}',
                isToday: isToday,
                fontSize: 13.5,
                color: inMonth ? paper.ink : paper.ink3,
              ),
            ),
            const SizedBox(height: 2),
            Expanded(
              child: ClipRect(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (final o in events.take(3)) ...[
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
                    if (events.length > 3)
                      Text(
                        '+${events.length - 3} more',
                        style: TextStyle(color: paper.ink3, fontSize: 10),
                        overflow: TextOverflow.ellipsis,
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
