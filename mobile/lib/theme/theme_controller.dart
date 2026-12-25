import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Persists the device-local ThemeMode (`system` / `light` / `dark`) in
/// SharedPreferences under `calendar.theme`, matching `web/src/theme.ts`.
class ThemeController extends ChangeNotifier {
  ThemeController(this._prefs) : _mode = _read(_prefs);

  static const String storageKey = 'calendar.theme';

  final SharedPreferences _prefs;
  ThemeMode _mode;

  SharedPreferences get prefs => _prefs;
  ThemeMode get mode => _mode;

  static ThemeMode _read(SharedPreferences prefs) {
    final value = prefs.getString(storageKey);
    return switch (value) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };
  }

  Future<void> setMode(ThemeMode mode) async {
    if (_mode == mode) return;
    _mode = mode;
    notifyListeners();
    if (mode == ThemeMode.system) {
      await _prefs.remove(storageKey);
    } else {
      await _prefs.setString(
        storageKey,
        mode == ThemeMode.dark ? 'dark' : 'light',
      );
    }
  }
}
