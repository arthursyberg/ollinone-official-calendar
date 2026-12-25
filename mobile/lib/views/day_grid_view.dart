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
                          child: LayoutBuilder(
                            builder: (context, constraints) {
                              final placed = _layoutDayEvents(
                                days[col],
                                timedByCol[col],
                              );
                              final colWidth = constraints.maxWidth;
                              return Stack(
                                children: [
                                  Column(
                                    children: [
                                      for (var h = 0; h < 24; h++)
                                        Container(
                                          height: _hourHeight,
                                          decoration: BoxDecoration(
                                            border: Border(
                                              bottom: BorderSide(
                                                color: paper.line,
                                              ),
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                  for (final p in placed)
                                    _positionedEvent(p, colWidth, paper),
                                ],
                              );
                            },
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

  List<_PlacedEvent> _layoutDayEvents(
    DateTime day,
    List<CalendarOccurrence> items,
  ) {
    final dayStart = dateOnly(day);
    final dayEnd = DateTime(day.year, day.month, day.day + 1);
    final spans = <_TimedSpan>[];
    for (final o in items) {
      final start = o.startDateTime?.toLocal() ?? dayStart;
      final end =
          o.endDateTime?.toLocal() ?? start.add(const Duration(hours: 1));
      final clampedStart = start.isBefore(dayStart) ? dayStart : start;
      final clampedEnd = end.isAfter(dayEnd) ? dayEnd : end;
      final startMin = clampedStart.difference(dayStart).inMinutes;
      final durMin = math.max(25, clampedEnd.difference(clampedStart).inMinutes);
      spans.add(
        _TimedSpan(
          occurrence: o,
          topMin: startMin,
          bottomMin: startMin + durMin,
        ),
      );
    }

    spans.sort((a, b) {
      final c = a.topMin.compareTo(b.topMin);
      return c != 0 ? c : b.bottomMin.compareTo(a.bottomMin);
    });

    final out = <_PlacedEvent>[];
    var cluster = <_PlacedEvent>[];
    var columnEnds = <int>[];
    var clusterEnd = -1;

    void closeCluster() {
      if (cluster.isEmpty) return;
      final cols = columnEnds.length;
      for (final p in cluster) {
        p.columns = cols;
        var minBlocked = cols;
        for (final other in cluster) {
          if (!identical(other, p) &&
              other.column > p.column &&
              other.span.topMin < p.span.bottomMin &&
              p.span.topMin < other.span.bottomMin) {
            if (other.column < minBlocked) minBlocked = other.column;
          }
        }
        p.spanColumns = math.max(1, minBlocked - p.column);
      }
      cluster = [];
      columnEnds = [];
    }

    for (final span in spans) {
      if (cluster.isNotEmpty && span.topMin >= clusterEnd) {
        closeCluster();
      }
      var col = columnEnds.indexWhere((end) => end <= span.topMin);
      if (col == -1) {
        col = columnEnds.length;
        columnEnds.add(span.bottomMin);
      } else {
        columnEnds[col] = span.bottomMin;
      }
      final placed = _PlacedEvent(span: span, column: col);
      cluster.add(placed);
      out.add(placed);
      if (span.bottomMin > clusterEnd) clusterEnd = span.bottomMin;
    }
    closeCluster();
    return out;
  }

  Widget _positionedEvent(
    _PlacedEvent placed,
    double colWidth,
    StudioPaperTheme paper,
  ) {
    final o = placed.span.occurrence;
    final startMinutes = placed.span.topMin;
    final durationMinutes = placed.span.bottomMin - placed.span.topMin;

    final top = (startMinutes / 60.0) * _hourHeight;
    final height = math.max(24.0, (durationMinutes / 60.0) * _hourHeight);

    const outerPad = 2.0;
    const gap = 2.0;
    final usable = math.max(20.0, colWidth - outerPad * 2);
    final slotWidth = usable / placed.columns;
    final left = outerPad + placed.column * slotWidth;
    final width = math.max(16.0, placed.spanColumns * slotWidth - gap);

    return Positioned(
      top: top,
      left: left,
      width: width,
      height: height,
      child: EventBlock(
        occurrence: o,
        calendarColor: calendarColors[o.calendarId] ?? paper.accent,
        timeLabel: formatOccurrenceTimeLabel(o),
        compact: height < 36 || width < 96,
        onTap: onTapOccurrence != null ? () => onTapOccurrence!(o) : null,
      ),
    );
  }
}

class _TimedSpan {
  const _TimedSpan({
    required this.occurrence,
    required this.topMin,
    required this.bottomMin,
  });

  final CalendarOccurrence occurrence;
  final int topMin;
  final int bottomMin;
}

class _PlacedEvent {
  _PlacedEvent({required this.span, required this.column});

  final _TimedSpan span;
  final int column;
  int columns = 1;
  int spanColumns = 1;
}
