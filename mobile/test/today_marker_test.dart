import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/widgets/today_marker.dart';

void main() {
  testWidgets('TodayMarker renders light mode 52%-92% #FFE14D swipe with #141A24 ink and no pill/circle', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: const Scaffold(
          body: Center(
            child: TodayMarker(label: '25', isToday: true),
          ),
        ),
      ),
    );

    final text = tester.widget<Text>(find.text('25'));
    expect(text.style?.color, const Color(0xFF141A24));
    expect(text.style?.fontFamily, 'Fraunces');

    final decorated = tester.widget<DecoratedBox>(find.byType(DecoratedBox));
    final decoration = decorated.decoration as BoxDecoration;
    expect(decoration.shape, BoxShape.rectangle);
    expect(decoration.borderRadius, isNull);
    final gradient = decoration.gradient as LinearGradient;
    expect(gradient.colors, const [
      Color(0x00000000),
      Color(0xFFFFE14D),
      Color(0xFFFFE14D),
      Color(0x00000000),
    ]);
    expect(gradient.stops, const [0.52, 0.52, 0.92, 0.92]);
  });

  testWidgets('TodayMarker renders dark mode 88%-100% #FFE14D underline with #FFE14D ink and no pill/circle', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.dark),
        home: const Scaffold(
          body: Center(
            child: TodayMarker(label: '25', isToday: true),
          ),
        ),
      ),
    );

    final text = tester.widget<Text>(find.text('25'));
    expect(text.style?.color, const Color(0xFFFFE14D));

    final decorated = tester.widget<DecoratedBox>(find.byType(DecoratedBox));
    final decoration = decorated.decoration as BoxDecoration;
    expect(decoration.shape, BoxShape.rectangle);
    expect(decoration.borderRadius, isNull);
    final gradient = decoration.gradient as LinearGradient;
    expect(gradient.colors, const [
      Color(0x00000000),
      Color(0xFFFFE14D),
      Color(0xFFFFE14D),
    ]);
    expect(gradient.stops, const [0.88, 0.88, 1.0]);
  });

  testWidgets('TodayMarker renders plain text without Marker swipe when isToday is false', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: StudioPaperTheme.themeData(Brightness.light),
        home: const Scaffold(
          body: Center(
            child: TodayMarker(label: '26', isToday: false),
          ),
        ),
      ),
    );

    final text = tester.widget<Text>(find.text('26'));
    expect(text.style?.color, const Color(0xFF141A24));
    expect(find.byType(DecoratedBox), findsNothing);
  });
}
