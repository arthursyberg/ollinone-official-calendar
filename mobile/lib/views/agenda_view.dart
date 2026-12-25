import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/event_block.dart';
import 'package:ollinone_calendar/widgets/today_marker.dart';

/// Chronological Agenda view showing upcoming days and their events.
class AgendaView extends StatelessWidget {
  const AgendaView({
    super.key,
    required this.selectedDate,
    required this.today,
    required this.occurrences,
    required this.calendarColors,
    this.dayCount = 14,
    this.onTapOccurrence,
  });

  final DateTime selectedDate;
  final DateTime today;
  final List<CalendarOccurrence> occurrences;
  final Map<String, Color> calendarColors;
  final int dayCount;
  final ValueChanged<CalendarOccurrence>? onTapOccurrence;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final start = dateOnly(selectedDate);
    final days = List.generate(
      dayCount,
      (i) => DateTime(start.year, start.month, start.day + i),
    );

    final nonEmptyDays = <(DateTime, List<CalendarOccurrence>)>[];
    for (final day in days) {
      final dayEvents = occurrences
          .where((o) => occurrenceFallsOnDay(o, day))
          .toList()
        ..sort((a, b) => a.start.compareTo(b.start));
      if (dayEvents.isNotEmpty || isSameDay(day, selectedDate)) {
        nonEmptyDays.add((day, dayEvents));
      }
    }

    return Container(
      color: paper.surface,
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(vertical: 8),
        itemCount: nonEmptyDays.length,
        separatorBuilder: (_, _) => Container(height: 1, color: paper.line),
        itemBuilder: (context, index) {
          final (day, events) = nonEmptyDays[index];
          final isToday = isSameDay(day, today);
          final weekday = weekdayShortNames[day.weekday - 1];
          final month = shortMonthNames[day.month - 1];

          return Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 72,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      TodayMarker(
                        label: '${day.day}',
                        isToday: isToday,
                        fontSize: 20,
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '$weekday, $month',
                        style: TextStyle(
                          color: isToday ? paper.todayInk : paper.ink3,
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: events.isEmpty
                      ? Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Text(
                            'No events',
                            style: TextStyle(color: paper.ink3, fontSize: 13),
                          ),
                        )
                      : Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            for (var i = 0; i < events.length; i++) ...[
                              EventBlock(
                                occurrence: events[i],
                                calendarColor:
                                    calendarColors[events[i].calendarId] ??
                                        paper.accent,
                                timeLabel: formatOccurrenceTimeLabel(events[i]),
                                onTap: onTapOccurrence != null
                                    ? () => onTapOccurrence!(events[i])
                                    : null,
                              ),
                              if (i < events.length - 1)
                                const SizedBox(height: 6),
                            ],
                          ],
                        ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}
