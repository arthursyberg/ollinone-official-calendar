import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/today_marker.dart';

/// 12-month Year overview for tablets (>= 900pt).
class YearView extends StatelessWidget {
  const YearView({
    super.key,
    required this.year,
    required this.selectedDate,
    required this.today,
    required this.occurrences,
    required this.onSelectDate,
  });

  final int year;
  final DateTime selectedDate;
  final DateTime today;
  final List<CalendarOccurrence> occurrences;
  final ValueChanged<DateTime> onSelectDate;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);

    return Container(
      color: paper.bg,
      child: GridView.builder(
        padding: const EdgeInsets.all(16),
        gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
          maxCrossAxisExtent: 260,
          mainAxisSpacing: 12,
          crossAxisSpacing: 12,
          childAspectRatio: 1.05,
        ),
        itemCount: 12,
        itemBuilder: (context, index) {
          final month = index + 1;
          final days = monthGridDays(year, month);
          return Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: paper.surface,
              borderRadius: BorderRadius.circular(paper.rLg),
              border: Border.all(color: paper.line),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  monthNames[month - 1],
                  style: paper.displayStyle(fontSize: 15),
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    for (final wd in weekdayNarrowNames)
                      Expanded(
                        child: Center(
                          child: Text(
                            wd,
                            style: TextStyle(
                              color: paper.ink3,
                              fontSize: 10,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 2),
                Expanded(
                  child: Column(
                    children: [
                      for (var w = 0; w < 6; w++)
                        Expanded(
                          child: Row(
                            children: [
                              for (var c = 0; c < 7; c++)
                                Expanded(
                                  child: _YearDayCell(
                                    day: days[w * 7 + c],
                                    inMonth: days[w * 7 + c].month == month,
                                    isToday: isSameDay(days[w * 7 + c], today),
                                    hasEvents: occurrences.any(
                                      (o) => occurrenceFallsOnDay(
                                        o,
                                        days[w * 7 + c],
                                      ),
                                    ),
                                    onTap: () => onSelectDate(days[w * 7 + c]),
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
        },
      ),
    );
  }
}

class _YearDayCell extends StatelessWidget {
  const _YearDayCell({
    required this.day,
    required this.inMonth,
    required this.isToday,
    required this.hasEvents,
    required this.onTap,
  });

  final DateTime day;
  final bool inMonth;
  final bool isToday;
  final bool hasEvents;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    if (!inMonth) return const SizedBox.shrink();

    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TodayMarker(
              label: '${day.day}',
              isToday: isToday,
              fontSize: 11,
              padding: const EdgeInsets.symmetric(horizontal: 2),
            ),
            if (hasEvents && !isToday)
              Container(
                width: 3,
                height: 3,
                decoration: BoxDecoration(
                  color: paper.accent,
                  borderRadius: BorderRadius.circular(1.5),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
