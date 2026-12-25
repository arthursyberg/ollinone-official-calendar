import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';

/// Opens the tight-cornered Studio Paper Settings modal sheet.
Future<void> showSettingsSheet(
  BuildContext context, {
  required ThemeController themeController,
  required String hubUrl,
  required String appUrl,
  required VoidCallback onDisconnect,
  String? userName,
  bool isOffline = false,
  bool busy = false,
}) {
  final paper = StudioPaperTheme.of(context);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: paper.surface,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(paper.rXl)),
      side: BorderSide(color: paper.line),
    ),
    builder: (sheetContext) {
      return SettingsSheet(
        themeController: themeController,
        hubUrl: hubUrl,
        appUrl: appUrl,
        userName: userName,
        isOffline: isOffline,
        busy: busy,
        onDisconnect: () {
          Navigator.of(sheetContext).pop();
          onDisconnect();
        },
      );
    },
  );
}

class SettingsSheet extends StatelessWidget {
  const SettingsSheet({
    super.key,
    required this.themeController,
    required this.hubUrl,
    required this.appUrl,
    required this.onDisconnect,
    this.userName,
    this.isOffline = false,
    this.busy = false,
  });

  final ThemeController themeController;
  final String hubUrl;
  final String appUrl;
  final String? userName;
  final bool isOffline;
  final bool busy;
  final VoidCallback onDisconnect;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);

    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Settings',
                    style: paper.displayStyle(fontSize: 20),
                  ),
                ),
                IconButton(
                  icon: Icon(Icons.close, color: paper.ink2, size: 20),
                  onPressed: () => Navigator.of(context).pop(),
                  visualDensity: VisualDensity.compact,
                  tooltip: 'Close',
                ),
              ],
            ),
            const SizedBox(height: 8),
            Container(height: 1, color: paper.line),
            const SizedBox(height: 16),
            Text(
              'Appearance',
              style: TextStyle(
                color: paper.ink3,
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.6,
              ),
            ),
            const SizedBox(height: 8),
            ListenableBuilder(
              listenable: themeController,
              builder: (context, _) {
                return Container(
                  padding: const EdgeInsets.all(3),
                  decoration: BoxDecoration(
                    color: paper.surface2,
                    borderRadius: BorderRadius.circular(paper.r),
                    border: Border.all(color: paper.line),
                  ),
                  child: Row(
                    children: [
                      for (final mode in ThemeMode.values)
                        Expanded(
                          child: _ThemeSegment(
                            label: switch (mode) {
                              ThemeMode.system => 'System',
                              ThemeMode.light => 'Light',
                              ThemeMode.dark => 'Dark',
                            },
                            selected: themeController.mode == mode,
                            onTap: () => themeController.setMode(mode),
                          ),
                        ),
                    ],
                  ),
                );
              },
            ),
            const SizedBox(height: 6),
            Text(
              'Theme preference is saved only on this device.',
              style: TextStyle(color: paper.ink3, fontSize: 12),
            ),
            const SizedBox(height: 18),
            Text(
              'Paired Hub',
              style: TextStyle(
                color: paper.ink3,
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.6,
              ),
            ),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: paper.surface2,
                borderRadius: BorderRadius.circular(paper.r),
                border: Border.all(color: paper.line),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          (userName != null && userName!.isNotEmpty)
                              ? userName!
                              : 'Signed in',
                          style: TextStyle(
                            color: paper.ink,
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 7,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: isOffline ? paper.surface3 : paper.accentTint,
                          borderRadius: BorderRadius.circular(paper.rXs),
                          border: Border.all(
                            color: isOffline ? paper.line2 : paper.accentSoft,
                          ),
                        ),
                        child: Text(
                          isOffline ? 'Offline' : 'Connected',
                          style: TextStyle(
                            color: isOffline ? paper.ink2 : paper.accent,
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (hubUrl.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      hubUrl,
                      style: TextStyle(color: paper.ink2, fontSize: 12.5),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                  if (appUrl.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      appUrl,
                      style: TextStyle(color: paper.ink3, fontSize: 11.5),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 16),
            OutlinedButton(
              onPressed: busy ? null : onDisconnect,
              style: OutlinedButton.styleFrom(
                foregroundColor: paper.danger,
                side: BorderSide(color: paper.line2),
                padding: const EdgeInsets.symmetric(vertical: 11),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(paper.r),
                ),
              ),
              child: const Text(
                'Disconnect',
                style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ThemeSegment extends StatelessWidget {
  const _ThemeSegment({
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

    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 7),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: selected ? paper.surface : Colors.transparent,
            borderRadius: BorderRadius.circular(paper.rSm),
            border: Border.all(
              color: selected ? paper.line2 : Colors.transparent,
            ),
          ),
          child: Text(
            label,
            style: TextStyle(
              color: selected ? paper.accent : paper.ink2,
              fontSize: 13,
              fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
            ),
          ),
        ),
      ),
    );
  }
}
