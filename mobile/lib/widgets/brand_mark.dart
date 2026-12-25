import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Tear-off calendar brand mark displaying [day] (typically today's day of month).
class BrandMark extends StatelessWidget {
  const BrandMark({super.key, required this.day});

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
