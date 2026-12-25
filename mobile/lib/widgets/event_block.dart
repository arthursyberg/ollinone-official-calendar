import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Resolved opaque OKLab Event Tint colors for a calendar event.
class EventTintColors {
  const EventTintColors({
    required this.background,
    required this.text,
    required this.edge,
  });

  final Color background;
  final Color text;
  final Color edge;

  factory EventTintColors.resolve(
    Color calendarColor,
    StudioPaperTheme paper, {
    bool pressed = false,
  }) {
    final isDark = paper.brightness == Brightness.dark;
    final bgMix = pressed ? (isDark ? 0.32 : 0.23) : (isDark ? 0.24 : 0.15);
    final textMix = isDark ? 0.36 : 0.48;
    return EventTintColors(
      background: mixOklab(calendarColor, paper.surface, bgMix),
      text: mixOklab(calendarColor, paper.ink, textMix),
      edge: calendarColor,
    );
  }
}

/// Renders a calendar occurrence with an opaque OKLab surface-mixed Event Tint,
/// contrast-mixed text, tight corners, and a 3pt solid left edge.
class EventBlock extends StatefulWidget {
  const EventBlock({
    super.key,
    required this.occurrence,
    required this.calendarColor,
    this.compact = false,
    this.timeLabel,
    this.onTap,
  });

  final CalendarOccurrence occurrence;
  final Color calendarColor;
  final bool compact;
  final String? timeLabel;
  final VoidCallback? onTap;

  @override
  State<EventBlock> createState() => _EventBlockState();
}

class _EventBlockState extends State<EventBlock> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final tint = EventTintColors.resolve(
      widget.calendarColor,
      paper,
      pressed: _pressed,
    );
    final occurrence = widget.occurrence;
    final compact = widget.compact;
    final timeLabel = widget.timeLabel;
    final displayTitle = occurrence.busyOnly
        ? 'Busy'
        : (occurrence.title.isEmpty ? '(Untitled)' : occurrence.title);

    final content = ClipRRect(
      borderRadius: BorderRadius.circular(paper.rXs),
      child: Container(
        padding: compact
            ? const EdgeInsets.symmetric(horizontal: 5, vertical: 2)
            : const EdgeInsets.fromLTRB(8, 4, 7, 4),
        decoration: BoxDecoration(
          color: tint.background,
          border: Border(
            left: BorderSide(color: tint.edge, width: 3),
          ),
        ),
        child: compact
            ? Text(
                timeLabel != null ? '$timeLabel $displayTitle' : displayTitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: tint.text,
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  height: 1.2,
                ),
              )
            : SingleChildScrollView(
                physics: const NeverScrollableScrollPhysics(),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      displayTitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: tint.text,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        height: 1.25,
                      ),
                    ),
                    if (timeLabel != null && timeLabel.isNotEmpty)
                      Text(
                        timeLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: tint.text,
                          fontSize: 11.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    if (!occurrence.busyOnly && occurrence.location.isNotEmpty)
                      Text(
                        occurrence.location,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: tint.text,
                          fontSize: 11.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                  ],
                ),
              ),
      ),
    );

    if (widget.onTap == null) return content;
    return GestureDetector(
      onTapDown: (_) => setState(() => _pressed = true),
      onTapUp: (_) => setState(() => _pressed = false),
      onTapCancel: () => setState(() => _pressed = false),
      onTap: widget.onTap,
      behavior: HitTestBehavior.opaque,
      child: content,
    );
  }
}
