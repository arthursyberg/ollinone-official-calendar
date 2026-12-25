import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Renders a date number in Fraunces with the Studio Paper Today Marker:
/// - Light mode: lower-half (52%-92%) #FFE14D swipe with #141A24 ink
/// - Dark mode: bottom (88%-100%) #FFE14D underline with #FFE14D ink
/// Never circles or pills.
class TodayMarker extends StatelessWidget {
  const TodayMarker({
    super.key,
    required this.label,
    required this.isToday,
    this.fontSize = 18,
    this.color,
    this.padding = const EdgeInsets.symmetric(horizontal: 3),
  });

  final String label;
  final bool isToday;
  final double fontSize;
  final Color? color;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final isDark = paper.brightness == Brightness.dark;
    final textColor = isToday ? paper.todayInk : (color ?? paper.ink);

    final text = Text(
      label,
      style: paper.displayStyle(
        fontSize: fontSize,
        fontWeight: isToday ? FontWeight.w700 : FontWeight.w600,
        color: textColor,
        height: 1.15,
      ),
    );

    if (!isToday) {
      return Padding(padding: padding, child: text);
    }

    final gradient = isDark
        ? LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              const Color(0x00000000),
              paper.marker,
              paper.marker,
            ],
            stops: const [0.88, 0.88, 1.0],
          )
        : LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              const Color(0x00000000),
              paper.marker,
              paper.marker,
              const Color(0x00000000),
            ],
            stops: const [0.52, 0.52, 0.92, 0.92],
          );

    return DecoratedBox(
      decoration: BoxDecoration(gradient: gradient),
      child: Padding(
        padding: padding,
        child: text,
      ),
    );
  }
}
