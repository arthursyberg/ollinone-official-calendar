import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  group('StudioPaperTheme & CoverTheme tokens', () {
    test('light theme tokens match web/src/styles.css', () {
      const light = StudioPaperTheme.light;
      expect(light.bg, const Color(0xFFEEF0F3));
      expect(light.surface, const Color(0xFFFFFFFF));
      expect(light.line, const Color(0xFFE3E6EB));
      expect(light.accent, const Color(0xFF2F45C8));
      expect(light.marker, const Color(0xFFFFE14D));
      expect(light.markerInk, const Color(0xFF141A24));
      expect(light.cover, const Color(0xFF141A45));
      expect(light.rXs, 3.0);
      expect(light.rSm, 5.0);
      expect(light.r, 6.0);
      expect(light.rLg, 8.0);
      expect(light.rXl, 10.0);
      expect(light.displayFontFamily, 'Fraunces');
    });

    test('dark theme tokens match web/src/styles.css', () {
      const dark = StudioPaperTheme.dark;
      expect(dark.bg, const Color(0xFF0D1015));
      expect(dark.surface, const Color(0xFF151A21));
      expect(dark.line, const Color(0xFF232A34));
      expect(dark.accent, const Color(0xFF8D9DFF));
      expect(dark.marker, const Color(0xFFFFE14D));
      expect(dark.markerInk, const Color(0xFF141A24));
      expect(dark.cover, const Color(0xFF10153A));
    });

    test('CoverTheme uses deep cobalt bg, light ink, and Marker accent', () {
      final lightCover = CoverTheme.forBrightness(Brightness.light);
      expect(lightCover.bg, const Color(0xFF141A45));
      expect(lightCover.ink, const Color(0xFFF1F2FB));
      expect(lightCover.ink2, const Color(0xFFC3C8E8));
      expect(lightCover.accent, const Color(0xFFFFE14D));
      expect(lightCover.accentInk, const Color(0xFF141A24));

      final darkCover = CoverTheme.forBrightness(Brightness.dark);
      expect(darkCover.bg, const Color(0xFF10153A));
      expect(darkCover.accent, const Color(0xFFFFE14D));
    });
  });

  group('ThemeController & ThemeMode resolution', () {
    testWidgets('persists System / Light / Dark override and resolves tokens', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final controller = ThemeController(prefs);
      expect(controller.mode, ThemeMode.system);

      late StudioPaperTheme resolved;
      await tester.pumpWidget(
        ListenableBuilder(
          listenable: controller,
          builder: (context, _) {
            return MaterialApp(
              themeMode: controller.mode,
              theme: StudioPaperTheme.themeData(Brightness.light),
              darkTheme: StudioPaperTheme.themeData(Brightness.dark),
              home: Builder(
                builder: (context) {
                  resolved = Theme.of(context).extension<StudioPaperTheme>()!;
                  return const SizedBox.shrink();
                },
              ),
            );
          },
        ),
      );

      // Default system brightness in WidgetTester is light.
      expect(resolved.bg, const Color(0xFFEEF0F3));

      await controller.setMode(ThemeMode.dark);
      await tester.pumpAndSettle();
      expect(resolved.bg, const Color(0xFF0D1015));
      expect(prefs.getString('calendar.theme'), 'dark');

      await controller.setMode(ThemeMode.light);
      await tester.pumpAndSettle();
      expect(resolved.bg, const Color(0xFFEEF0F3));
      expect(prefs.getString('calendar.theme'), 'light');

      await controller.setMode(ThemeMode.system);
      await tester.pumpAndSettle();
      expect(prefs.getString('calendar.theme'), isNull);

      // Following system brightness when ThemeMode.system is active.
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pumpAndSettle();
      expect(resolved.bg, const Color(0xFF0D1015));
      tester.platformDispatcher.clearPlatformBrightnessTestValue();

      // Reloading controller restores saved preference.
      await controller.setMode(ThemeMode.dark);
      final reloaded = ThemeController(prefs);
      expect(reloaded.mode, ThemeMode.dark);
    });
  });
}
