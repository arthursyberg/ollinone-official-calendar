import 'dart:math' as math;
import 'package:material_ui/material_ui.dart';

/// Mixes two [Color]s in OKLab perceptual color space, matching CSS
/// `color-mix(in oklab, a weightA, b)`.
Color mixOklab(Color a, Color b, double weightA) {
  final t = weightA.clamp(0.0, 1.0);
  final labA = _srgbToOklab(a);
  final labB = _srgbToOklab(b);
  final l = labA.$1 * t + labB.$1 * (1 - t);
  final ca = labA.$2 * t + labB.$2 * (1 - t);
  final cb = labA.$3 * t + labB.$3 * (1 - t);
  final alpha = a.a * t + b.a * (1 - t);
  return _oklabToSrgb(l, ca, cb, alpha);
}

double _linearize(double c) =>
    c <= 0.04045 ? c / 12.92 : math.pow((c + 0.055) / 1.055, 2.4).toDouble();

double _delinearize(double c) {
  final clamped = c.clamp(0.0, 1.0);
  return clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * math.pow(clamped, 1.0 / 2.4).toDouble() - 0.055;
}

double _cbrt(double x) =>
    x < 0 ? -math.pow(-x, 1.0 / 3.0).toDouble() : math.pow(x, 1.0 / 3.0).toDouble();

(double, double, double) _srgbToOklab(Color color) {
  final r = _linearize(color.r);
  final g = _linearize(color.g);
  final b = _linearize(color.b);

  final l = _cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  final m = _cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  final s = _cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return (
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  );
}

Color _oklabToSrgb(double l, double a, double b, double alpha) {
  final l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  final m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  final s_ = l - 0.0894841775 * a - 1.2914855480 * b;

  final l3 = l_ * l_ * l_;
  final m3 = m_ * m_ * m_;
  final s3 = s_ * s_ * s_;

  final r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  final g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  final bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;

  return Color.from(
    alpha: alpha.clamp(0.0, 1.0),
    red: _delinearize(r),
    green: _delinearize(g),
    blue: _delinearize(bl),
  );
}

/// Studio Paper design tokens mirroring `web/src/styles.css`.
@immutable
class StudioPaperTheme extends ThemeExtension<StudioPaperTheme> {
  const StudioPaperTheme({
    required this.brightness,
    required this.bg,
    required this.bgDeep,
    required this.surface,
    required this.surface2,
    required this.surface3,
    required this.ink,
    required this.ink2,
    required this.ink3,
    required this.line,
    required this.line2,
    required this.accent,
    required this.accentHover,
    required this.accentInk,
    required this.accentSoft,
    required this.accentTint,
    required this.danger,
    required this.dangerInk,
    required this.marker,
    required this.markerInk,
    required this.cover,
    required this.todayInk,
    required this.ok,
    this.rXs = 3.0,
    this.rSm = 5.0,
    this.r = 6.0,
    this.rLg = 8.0,
    this.rXl = 10.0,
    this.displayFontFamily = 'Fraunces',
  });

  final Brightness brightness;
  final Color bg;
  final Color bgDeep;
  final Color surface;
  final Color surface2;
  final Color surface3;
  final Color ink;
  final Color ink2;
  final Color ink3;
  final Color line;
  final Color line2;
  final Color accent;
  final Color accentHover;
  final Color accentInk;
  final Color accentSoft;
  final Color accentTint;
  final Color danger;
  final Color dangerInk;
  final Color marker;
  final Color markerInk;
  final Color cover;
  final Color todayInk;
  final Color ok;
  final double rXs;
  final double rSm;
  final double r;
  final double rLg;
  final double rXl;
  final String displayFontFamily;

  static const StudioPaperTheme light = StudioPaperTheme(
    brightness: Brightness.light,
    bg: Color(0xFFEEF0F3),
    bgDeep: Color(0xFFE4E7EC),
    surface: Color(0xFFFFFFFF),
    surface2: Color(0xFFF6F7F9),
    surface3: Color(0xFFECEFF3),
    ink: Color(0xFF141A24),
    ink2: Color(0xFF485164),
    ink3: Color(0xFF5B6475),
    line: Color(0xFFE3E6EB),
    line2: Color(0xFFD0D5DD),
    accent: Color(0xFF2F45C8),
    accentHover: Color(0xFF2436A6),
    accentInk: Color(0xFFFFFFFF),
    accentSoft: Color(0xFFDFE4FB),
    accentTint: Color(0xFFEFF1FD),
    danger: Color(0xFFB8232F),
    dangerInk: Color(0xFFFFFFFF),
    marker: Color(0xFFFFE14D),
    markerInk: Color(0xFF141A24),
    cover: Color(0xFF141A45),
    todayInk: Color(0xFF141A24),
    ok: Color(0xFF1D7F55),
  );

  static const StudioPaperTheme dark = StudioPaperTheme(
    brightness: Brightness.dark,
    bg: Color(0xFF0D1015),
    bgDeep: Color(0xFF090B0F),
    surface: Color(0xFF151A21),
    surface2: Color(0xFF1B2129),
    surface3: Color(0xFF222933),
    ink: Color(0xFFE8ECF2),
    ink2: Color(0xFFAAB3C1),
    ink3: Color(0xFF939DAC),
    line: Color(0xFF232A34),
    line2: Color(0xFF313A47),
    accent: Color(0xFF8D9DFF),
    accentHover: Color(0xFFA3B0FF),
    accentInk: Color(0xFF0B0F2A),
    accentSoft: Color(0xFF252C5C),
    accentTint: Color(0xFF191E3B),
    danger: Color(0xFFFF7D86),
    dangerInk: Color(0xFF2A080C),
    marker: Color(0xFFFFE14D),
    markerInk: Color(0xFF141A24),
    cover: Color(0xFF10153A),
    todayInk: Color(0xFFFFE14D),
    ok: Color(0xFF1D7F55),
  );

  TextStyle displayStyle({
    double fontSize = 24,
    FontWeight fontWeight = FontWeight.w600,
    FontStyle fontStyle = FontStyle.normal,
    Color? color,
    double? height,
  }) {
    return TextStyle(
      fontFamily: displayFontFamily,
      fontSize: fontSize,
      fontWeight: fontWeight,
      fontStyle: fontStyle,
      color: color ?? ink,
      height: height,
    );
  }

  static StudioPaperTheme of(BuildContext context) {
    return Theme.of(context).extension<StudioPaperTheme>() ?? light;
  }

  static ThemeData themeData(Brightness brightness) {
    final tokens = brightness == Brightness.dark ? dark : light;
    final coverTokens = CoverTheme.forBrightness(brightness);
    final base = brightness == Brightness.dark
        ? ThemeData.dark(useMaterial3: true)
        : ThemeData.light(useMaterial3: true);

    return base.copyWith(
      scaffoldBackgroundColor: tokens.bg,
      canvasColor: tokens.surface,
      dividerColor: tokens.line,
      colorScheme: ColorScheme(
        brightness: brightness,
        primary: tokens.accent,
        onPrimary: tokens.accentInk,
        secondary: tokens.marker,
        onSecondary: tokens.markerInk,
        error: tokens.danger,
        onError: tokens.dangerInk,
        surface: tokens.surface,
        onSurface: tokens.ink,
        outline: tokens.line,
        outlineVariant: tokens.line2,
      ),
      dividerTheme: DividerThemeData(
        color: tokens.line,
        thickness: 1,
        space: 1,
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: tokens.surface,
        foregroundColor: tokens.ink,
        elevation: 0,
        scrolledUnderElevation: 0,
        shape: Border(bottom: BorderSide(color: tokens.line)),
      ),
      cardTheme: CardThemeData(
        color: tokens.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(tokens.rLg),
          side: BorderSide(color: tokens.line),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: tokens.accent,
          foregroundColor: tokens.accentInk,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(tokens.r),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: tokens.accent,
          foregroundColor: tokens.accentInk,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(tokens.r),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: tokens.ink,
          side: BorderSide(color: tokens.line2),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(tokens.r),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: tokens.surface,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(tokens.r),
          borderSide: BorderSide(color: tokens.line2),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(tokens.r),
          borderSide: BorderSide(color: tokens.line2),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(tokens.r),
          borderSide: BorderSide(color: tokens.accent, width: 1.5),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: tokens.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(tokens.rXl),
          side: BorderSide(color: tokens.line),
        ),
      ),
      extensions: <ThemeExtension<dynamic>>[tokens, coverTokens],
    );
  }

  @override
  StudioPaperTheme copyWith({
    Brightness? brightness,
    Color? bg,
    Color? bgDeep,
    Color? surface,
    Color? surface2,
    Color? surface3,
    Color? ink,
    Color? ink2,
    Color? ink3,
    Color? line,
    Color? line2,
    Color? accent,
    Color? accentHover,
    Color? accentInk,
    Color? accentSoft,
    Color? accentTint,
    Color? danger,
    Color? dangerInk,
    Color? marker,
    Color? markerInk,
    Color? cover,
    Color? todayInk,
    Color? ok,
  }) {
    return StudioPaperTheme(
      brightness: brightness ?? this.brightness,
      bg: bg ?? this.bg,
      bgDeep: bgDeep ?? this.bgDeep,
      surface: surface ?? this.surface,
      surface2: surface2 ?? this.surface2,
      surface3: surface3 ?? this.surface3,
      ink: ink ?? this.ink,
      ink2: ink2 ?? this.ink2,
      ink3: ink3 ?? this.ink3,
      line: line ?? this.line,
      line2: line2 ?? this.line2,
      accent: accent ?? this.accent,
      accentHover: accentHover ?? this.accentHover,
      accentInk: accentInk ?? this.accentInk,
      accentSoft: accentSoft ?? this.accentSoft,
      accentTint: accentTint ?? this.accentTint,
      danger: danger ?? this.danger,
      dangerInk: dangerInk ?? this.dangerInk,
      marker: marker ?? this.marker,
      markerInk: markerInk ?? this.markerInk,
      cover: cover ?? this.cover,
      todayInk: todayInk ?? this.todayInk,
      ok: ok ?? this.ok,
      rXs: rXs,
      rSm: rSm,
      r: r,
      rLg: rLg,
      rXl: rXl,
      displayFontFamily: displayFontFamily,
    );
  }

  @override
  StudioPaperTheme lerp(ThemeExtension<StudioPaperTheme>? other, double t) {
    if (other is! StudioPaperTheme) return this;
    return StudioPaperTheme(
      brightness: t < 0.5 ? brightness : other.brightness,
      bg: Color.lerp(bg, other.bg, t)!,
      bgDeep: Color.lerp(bgDeep, other.bgDeep, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      surface2: Color.lerp(surface2, other.surface2, t)!,
      surface3: Color.lerp(surface3, other.surface3, t)!,
      ink: Color.lerp(ink, other.ink, t)!,
      ink2: Color.lerp(ink2, other.ink2, t)!,
      ink3: Color.lerp(ink3, other.ink3, t)!,
      line: Color.lerp(line, other.line, t)!,
      line2: Color.lerp(line2, other.line2, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      accentHover: Color.lerp(accentHover, other.accentHover, t)!,
      accentInk: Color.lerp(accentInk, other.accentInk, t)!,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t)!,
      accentTint: Color.lerp(accentTint, other.accentTint, t)!,
      danger: Color.lerp(danger, other.danger, t)!,
      dangerInk: Color.lerp(dangerInk, other.dangerInk, t)!,
      marker: Color.lerp(marker, other.marker, t)!,
      markerInk: Color.lerp(markerInk, other.markerInk, t)!,
      cover: Color.lerp(cover, other.cover, t)!,
      todayInk: Color.lerp(todayInk, other.todayInk, t)!,
      ok: Color.lerp(ok, other.ok, t)!,
    );
  }
}

/// Deep cobalt Cover token scope matching `.sidebar` in `web/src/styles.css`.
@immutable
class CoverTheme extends ThemeExtension<CoverTheme> {
  const CoverTheme({
    required this.bg,
    required this.surface,
    required this.surface2,
    required this.surface3,
    required this.ink,
    required this.ink2,
    required this.ink3,
    required this.line,
    required this.line2,
    required this.accent,
    required this.accentHover,
    required this.accentInk,
    required this.accentSoft,
    required this.accentTint,
  });

  final Color bg;
  final Color surface;
  final Color surface2;
  final Color surface3;
  final Color ink;
  final Color ink2;
  final Color ink3;
  final Color line;
  final Color line2;
  final Color accent;
  final Color accentHover;
  final Color accentInk;
  final Color accentSoft;
  final Color accentTint;

  factory CoverTheme.forBrightness(Brightness brightness) {
    final cover = brightness == Brightness.dark
        ? StudioPaperTheme.dark.cover
        : StudioPaperTheme.light.cover;
    const marker = Color(0xFFFFE14D);
    const markerInk = Color(0xFF141A24);
    const white = Color(0xFFFFFFFF);
    return CoverTheme(
      bg: cover,
      surface: mixOklab(cover, white, 0.88),
      surface2: mixOklab(cover, white, 0.82),
      surface3: mixOklab(cover, white, 0.76),
      ink: const Color(0xFFF1F2FB),
      ink2: const Color(0xFFC3C8E8),
      ink3: const Color(0xFFA9AFD6),
      line: mixOklab(cover, white, 0.84),
      line2: mixOklab(cover, white, 0.72),
      accent: marker,
      accentHover: const Color(0xFFFFE976),
      accentInk: markerInk,
      accentSoft: mixOklab(marker, cover, 0.22),
      accentTint: mixOklab(marker, cover, 0.10),
    );
  }

  static CoverTheme of(BuildContext context) {
    return Theme.of(context).extension<CoverTheme>() ??
        CoverTheme.forBrightness(Theme.of(context).brightness);
  }

  @override
  CoverTheme copyWith({
    Color? bg,
    Color? surface,
    Color? surface2,
    Color? surface3,
    Color? ink,
    Color? ink2,
    Color? ink3,
    Color? line,
    Color? line2,
    Color? accent,
    Color? accentHover,
    Color? accentInk,
    Color? accentSoft,
    Color? accentTint,
  }) {
    return CoverTheme(
      bg: bg ?? this.bg,
      surface: surface ?? this.surface,
      surface2: surface2 ?? this.surface2,
      surface3: surface3 ?? this.surface3,
      ink: ink ?? this.ink,
      ink2: ink2 ?? this.ink2,
      ink3: ink3 ?? this.ink3,
      line: line ?? this.line,
      line2: line2 ?? this.line2,
      accent: accent ?? this.accent,
      accentHover: accentHover ?? this.accentHover,
      accentInk: accentInk ?? this.accentInk,
      accentSoft: accentSoft ?? this.accentSoft,
      accentTint: accentTint ?? this.accentTint,
    );
  }

  @override
  CoverTheme lerp(ThemeExtension<CoverTheme>? other, double t) {
    if (other is! CoverTheme) return this;
    return CoverTheme(
      bg: Color.lerp(bg, other.bg, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      surface2: Color.lerp(surface2, other.surface2, t)!,
      surface3: Color.lerp(surface3, other.surface3, t)!,
      ink: Color.lerp(ink, other.ink, t)!,
      ink2: Color.lerp(ink2, other.ink2, t)!,
      ink3: Color.lerp(ink3, other.ink3, t)!,
      line: Color.lerp(line, other.line, t)!,
      line2: Color.lerp(line2, other.line2, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      accentHover: Color.lerp(accentHover, other.accentHover, t)!,
      accentInk: Color.lerp(accentInk, other.accentInk, t)!,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t)!,
      accentTint: Color.lerp(accentTint, other.accentTint, t)!,
    );
  }
}

/// Applies the deep cobalt Cover token scope to its subtree (used for Pairing
/// and the calendar drawer/sidebar).
class CoverScope extends StatelessWidget {
  const CoverScope({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final cover = CoverTheme.of(context);
    final base = Theme.of(context);

    return Theme(
      data: base.copyWith(
        scaffoldBackgroundColor: cover.bg,
        canvasColor: cover.surface,
        dividerColor: cover.line,
        colorScheme: ColorScheme(
          brightness: Brightness.dark,
          primary: cover.accent,
          onPrimary: cover.accentInk,
          secondary: cover.accent,
          onSecondary: cover.accentInk,
          error: const Color(0xFFFF7D86),
          onError: const Color(0xFF2A080C),
          surface: cover.surface,
          onSurface: cover.ink,
          outline: cover.line,
          outlineVariant: cover.line2,
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: cover.accent,
            foregroundColor: cover.accentInk,
            elevation: 0,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(paper.r),
            ),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            foregroundColor: cover.ink,
            side: BorderSide(color: cover.line2),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(paper.r),
            ),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: cover.surface,
          hintStyle: TextStyle(color: cover.ink3),
          labelStyle: TextStyle(color: cover.ink2),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(paper.r),
            borderSide: BorderSide(color: cover.line2),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(paper.r),
            borderSide: BorderSide(color: cover.line2),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(paper.r),
            borderSide: BorderSide(color: cover.accent, width: 1.5),
          ),
        ),
      ),
      child: DefaultTextStyle.merge(
        style: TextStyle(color: cover.ink),
        child: child,
      ),
    );
  }
}
