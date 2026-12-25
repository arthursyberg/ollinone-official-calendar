import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';

/// Deep cobalt Cover drawer/sidebar containing the tear-off brand mark,
/// interactive mini-month navigator, calendar visibility list, and settings.
class CoverPanel extends StatefulWidget {
  const CoverPanel({
    super.key,
    required this.selectedDate,
    required this.today,
    required this.calendars,
    required this.themeController,
    required this.appUrl,
    required this.onSelectDate,
    required this.onToggleCalendar,
    required this.onDisconnect,
    this.tasks = const [],
    this.onToggleTask,
    this.onOpenTasks,
    this.userName,
    this.busy = false,
  });

  final DateTime selectedDate;
  final DateTime today;
  final List<CalendarInfo> calendars;
  final ThemeController themeController;
  final String appUrl;
  final String? userName;
  final bool busy;
  final ValueChanged<DateTime> onSelectDate;
  final ValueChanged<CalendarInfo> onToggleCalendar;
  final VoidCallback onDisconnect;
  final List<CalendarTask> tasks;
  final ValueChanged<CalendarTask>? onToggleTask;
  final VoidCallback? onOpenTasks;

  @override
  State<CoverPanel> createState() => _CoverPanelState();
}

class _CoverPanelState extends State<CoverPanel> {
  late DateTime _displayedMonth;

  @override
  void initState() {
    super.initState();
    _displayedMonth = DateTime(
      widget.selectedDate.year,
      widget.selectedDate.month,
    );
  }

  @override
  void didUpdateWidget(covariant CoverPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedDate.year != widget.selectedDate.year ||
        oldWidget.selectedDate.month != widget.selectedDate.month) {
      _displayedMonth = DateTime(
        widget.selectedDate.year,
        widget.selectedDate.month,
      );
    }
  }

  void _shiftMonth(int delta) {
    setState(() {
      _displayedMonth = DateTime(
        _displayedMonth.year,
        _displayedMonth.month + delta,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);

    return CoverScope(
      child: Container(
        key: const Key('cover-panel-root'),
        color: cover.bg,
        child: SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
                child: Row(
                  children: [
                    _BrandMark(
                      key: const Key('brand-mark'),
                      day: widget.today.day,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Calendar',
                            style: paper.displayStyle(
                              fontSize: 21,
                              color: cover.ink,
                              height: 1.1,
                            ),
                          ),
                          if (widget.userName != null &&
                              widget.userName!.isNotEmpty)
                            Text(
                              widget.userName!,
                              style: TextStyle(
                                color: cover.ink2,
                                fontSize: 12.5,
                                fontWeight: FontWeight.w500,
                              ),
                              overflow: TextOverflow.ellipsis,
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              Container(height: 1, color: cover.line),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 12,
                  ),
                  children: [
                    _MiniMonthNavigator(
                      displayedMonth: _displayedMonth,
                      selectedDate: widget.selectedDate,
                      today: widget.today,
                      onPreviousMonth: () => _shiftMonth(-1),
                      onNextMonth: () => _shiftMonth(1),
                      onSelectDate: widget.onSelectDate,
                    ),
                    const SizedBox(height: 16),
                    Container(height: 1, color: cover.line),
                    const SizedBox(height: 12),
                    Text(
                      'CALENDARS',
                      style: TextStyle(
                        color: cover.ink3,
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        letterSpacing: 0.8,
                      ),
                    ),
                    const SizedBox(height: 8),
                    if (widget.calendars.isEmpty)
                      Text(
                        'No calendars',
                        style: TextStyle(color: cover.ink3, fontSize: 13),
                      )
                    else
                      for (final cal in widget.calendars)
                        _CalendarToggleRow(
                          calendar: cal,
                          onTap: () => widget.onToggleCalendar(cal),
                        ),
                    const SizedBox(height: 16),
                    Container(height: 1, color: cover.line),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            'TASKS',
                            style: TextStyle(
                              color: cover.ink3,
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              letterSpacing: 0.8,
                            ),
                          ),
                        ),
                        if (widget.onOpenTasks != null)
                          GestureDetector(
                            key: const Key('cover-open-tasks'),
                            onTap: widget.onOpenTasks,
                            child: Text(
                              'Manage',
                              style: TextStyle(
                                color: cover.ink2,
                                fontSize: 11.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    if (widget.tasks.isEmpty)
                      Text(
                        'No tasks',
                        style: TextStyle(color: cover.ink3, fontSize: 13),
                      )
                    else
                      for (final task in widget.tasks.take(6))
                        _CoverTaskRow(
                          task: task,
                          onTap: widget.onToggleTask != null
                              ? () => widget.onToggleTask!(task)
                              : null,
                        ),
                  ],
                ),
              ),
              Container(height: 1, color: cover.line),
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    ListenableBuilder(
                      listenable: widget.themeController,
                      builder: (context, _) {
                        return Row(
                          children: [
                            for (final mode in ThemeMode.values) ...[
                              Expanded(
                                child: _ThemeChoiceChip(
                                  label: switch (mode) {
                                    ThemeMode.system => 'System',
                                    ThemeMode.light => 'Light',
                                    ThemeMode.dark => 'Dark',
                                  },
                                  selected: widget.themeController.mode == mode,
                                  onTap: () => widget.themeController.setMode(mode),
                                ),
                              ),
                              if (mode != ThemeMode.dark)
                                const SizedBox(width: 4),
                            ],
                          ],
                        );
                      },
                    ),
                    const SizedBox(height: 10),
                    Text(
                      widget.appUrl,
                      style: TextStyle(color: cover.ink3, fontSize: 11),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 6),
                    OutlinedButton(
                      onPressed: widget.busy ? null : widget.onDisconnect,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: cover.ink,
                        side: BorderSide(color: cover.line2),
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        minimumSize: const Size.fromHeight(34),
                      ),
                      child: const Text(
                        'Disconnect',
                        style: TextStyle(fontSize: 13),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _BrandMark extends StatelessWidget {
  const _BrandMark({super.key, required this.day});

  final int day;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);
    const ink = Color(0xFF141A24);

    return SizedBox(
      width: 34,
      height: 39,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            top: 3,
            left: 0,
            right: 0,
            bottom: 0,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(paper.rSm),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(height: 11, color: paper.marker),
                  Expanded(
                    child: Container(
                      color: ink,
                      alignment: Alignment.center,
                      child: Text(
                        '$day',
                        style: paper.displayStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                          color: cover.ink,
                          height: 1.0,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          for (final left in const [9.0, 22.0])
            Positioned(
              top: 0,
              left: left,
              child: Container(
                width: 3,
                height: 8,
                decoration: BoxDecoration(
                  color: ink,
                  borderRadius: BorderRadius.circular(2),
                  border: Border.all(color: cover.bg, width: 0.75),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _MiniMonthNavigator extends StatelessWidget {
  const _MiniMonthNavigator({
    required this.displayedMonth,
    required this.selectedDate,
    required this.today,
    required this.onPreviousMonth,
    required this.onNextMonth,
    required this.onSelectDate,
  });

  final DateTime displayedMonth;
  final DateTime selectedDate;
  final DateTime today;
  final VoidCallback onPreviousMonth;
  final VoidCallback onNextMonth;
  final ValueChanged<DateTime> onSelectDate;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);
    final days = monthGridDays(displayedMonth.year, displayedMonth.month);
    final title =
        '${monthNames[displayedMonth.month - 1]} ${displayedMonth.year}';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                title,
                style: paper.displayStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: cover.ink,
                ),
              ),
            ),
            IconButton(
              icon: Icon(Icons.chevron_left, size: 18, color: cover.ink2),
              onPressed: onPreviousMonth,
              visualDensity: VisualDensity.compact,
              tooltip: 'Previous month',
            ),
            IconButton(
              icon: Icon(Icons.chevron_right, size: 18, color: cover.ink2),
              onPressed: onNextMonth,
              visualDensity: VisualDensity.compact,
              tooltip: 'Next month',
            ),
          ],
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
                      color: cover.ink3,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 4),
        for (var week = 0; week < 6; week++)
          Row(
            children: [
              for (var col = 0; col < 7; col++)
                Expanded(
                  child: _MiniDayCell(
                    date: days[week * 7 + col],
                    inMonth: days[week * 7 + col].month == displayedMonth.month,
                    isToday: isSameDay(days[week * 7 + col], today),
                    isSelected: isSameDay(days[week * 7 + col], selectedDate),
                    onTap: () => onSelectDate(days[week * 7 + col]),
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

class _MiniDayCell extends StatelessWidget {
  const _MiniDayCell({
    required this.date,
    required this.inMonth,
    required this.isToday,
    required this.isSelected,
    required this.onTap,
  });

  final DateTime date;
  final bool inMonth;
  final bool isToday;
  final bool isSelected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);

    Color? bg;
    Color fg = inMonth ? cover.ink : cover.ink3.withValues(alpha: 0.45);
    FontWeight weight = FontWeight.w500;

    if (isToday && isSelected) {
      bg = cover.accent;
      fg = cover.accentInk;
      weight = FontWeight.w700;
    } else if (isSelected) {
      bg = cover.surface2;
      fg = cover.ink;
      weight = FontWeight.w700;
    } else if (isToday) {
      fg = cover.accent;
      weight = FontWeight.w700;
    }

    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        height: 28,
        margin: const EdgeInsets.all(1),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(paper.rXs),
        ),
        child: Text(
          '${date.day}',
          style: TextStyle(
            color: fg,
            fontSize: 12,
            fontWeight: weight,
          ),
        ),
      ),
    );
  }
}

class _CalendarToggleRow extends StatelessWidget {
  const _CalendarToggleRow({
    required this.calendar,
    required this.onTap,
  });

  final CalendarInfo calendar;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);
    final visible = !calendar.hidden;

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(paper.rXs),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
        child: Row(
          children: [
            Container(
              width: 14,
              height: 14,
              decoration: BoxDecoration(
                color: visible ? calendar.color : Colors.transparent,
                borderRadius: BorderRadius.circular(paper.rXs),
                border: Border.all(
                  color: calendar.color,
                  width: 1.5,
                ),
              ),
              child: visible
                  ? const Icon(Icons.check, size: 11, color: Colors.white)
                  : null,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                calendar.name,
                style: TextStyle(
                  color: visible ? cover.ink : cover.ink3,
                  fontSize: 13.5,
                  fontWeight: FontWeight.w500,
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _CoverTaskRow extends StatelessWidget {
  const _CoverTaskRow({required this.task, this.onTap});

  final CalendarTask task;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final cover = CoverTheme.of(context);
    final paper = StudioPaperTheme.of(context);
    return InkWell(
      key: Key('cover-task-toggle-${task.id}'),
      onTap: onTap,
      borderRadius: BorderRadius.circular(paper.rSm),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
        child: Row(
          children: [
            Icon(
              task.completed ? Icons.check_box : Icons.check_box_outline_blank,
              size: 16,
              color: task.completed ? cover.ink3 : cover.ink2,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                task.title.isEmpty ? '(Untitled task)' : task.title,
                style: TextStyle(
                  color: task.completed ? cover.ink3 : cover.ink,
                  fontSize: 13,
                  decoration:
                      task.completed ? TextDecoration.lineThrough : null,
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ThemeChoiceChip extends StatelessWidget {
  const _ThemeChoiceChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);

    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 5),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: selected ? cover.surface2 : Colors.transparent,
          borderRadius: BorderRadius.circular(paper.rXs),
          border: Border.all(color: selected ? cover.line2 : cover.line),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? cover.ink : cover.ink2,
            fontSize: 11.5,
            fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
          ),
        ),
      ),
    );
  }
}
