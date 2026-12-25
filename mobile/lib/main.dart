import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/app.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final prefs = await SharedPreferences.getInstance();
  final themeController = ThemeController(prefs);
  runApp(OllinOneCalendarApp(themeController: themeController));
}
