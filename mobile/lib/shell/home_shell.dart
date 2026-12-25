import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({
    super.key,
    required this.session,
    required this.oidcClient,
    required this.themeController,
    required this.onSessionUpdated,
    required this.onDisconnected,
  });

  final PairingSession session;
  final OidcClient oidcClient;
  final ThemeController themeController;
  final ValueChanged<PairingSession> onSessionUpdated;
  final ValueChanged<String> onDisconnected;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  bool _busy = false;
  String? _status;

  Future<void> _refresh() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _status = null;
    });
    try {
      final updated = await widget.oidcClient.refresh();
      if (!mounted) return;
      widget.onSessionUpdated(updated);
      setState(() {
        _status = 'Session refreshed.';
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _status = err.toString();
      });
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
        });
      }
    }
  }

  Future<void> _disconnect() async {
    if (_busy) return;
    setState(() {
      _busy = true;
    });
    await widget.oidcClient.disconnect();
    if (!mounted) return;
    widget.onDisconnected(
      "Disconnected. Your phone's browser remains signed in to the Hub.",
    );
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final session = widget.session;

    return Scaffold(
      backgroundColor: paper.bg,
      appBar: AppBar(
        title: Text(
          'Calendar',
          style: paper.displayStyle(fontSize: 22),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: paper.surface,
              borderRadius: BorderRadius.circular(paper.rLg),
              border: Border.all(color: paper.line),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Paired Hub',
                  style: paper.displayStyle(fontSize: 18),
                ),
                const SizedBox(height: 12),
                if (session.userName != null) ...[
                  _InfoRow(label: 'User', value: session.userName!, paper: paper),
                  Divider(color: paper.line, height: 16),
                ],
                _InfoRow(label: 'Hub', value: session.hubUrl, paper: paper),
                Divider(color: paper.line, height: 16),
                _InfoRow(label: 'Calendar', value: session.appUrl, paper: paper),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: paper.surface,
              borderRadius: BorderRadius.circular(paper.rLg),
              border: Border.all(color: paper.line),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Appearance',
                  style: paper.displayStyle(fontSize: 18),
                ),
                const SizedBox(height: 12),
                ListenableBuilder(
                  listenable: widget.themeController,
                  builder: (context, _) {
                    return SegmentedButton<ThemeMode>(
                      segments: const [
                        ButtonSegment(
                          value: ThemeMode.system,
                          label: Text('System'),
                        ),
                        ButtonSegment(
                          value: ThemeMode.light,
                          label: Text('Light'),
                        ),
                        ButtonSegment(
                          value: ThemeMode.dark,
                          label: Text('Dark'),
                        ),
                      ],
                      selected: {widget.themeController.mode},
                      style: SegmentedButton.styleFrom(
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(paper.r),
                        ),
                      ),
                      onSelectionChanged: (modes) {
                        widget.themeController.setMode(modes.first);
                      },
                    );
                  },
                ),
              ],
            ),
          ),
          if (_status != null) ...[
            const SizedBox(height: 12),
            Text(
              _status!,
              style: TextStyle(color: paper.ink2, fontSize: 13),
            ),
          ],
          const SizedBox(height: 20),
          OutlinedButton(
            onPressed: _busy ? null : _refresh,
            child: const Text('Refresh session'),
          ),
          const SizedBox(height: 10),
          OutlinedButton(
            onPressed: _busy ? null : _disconnect,
            style: OutlinedButton.styleFrom(
              foregroundColor: paper.danger,
              side: BorderSide(color: paper.danger),
            ),
            child: const Text('Disconnect'),
          ),
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({
    required this.label,
    required this.value,
    required this.paper,
  });

  final String label;
  final String value;
  final StudioPaperTheme paper;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 76,
          child: Text(
            label,
            style: TextStyle(color: paper.ink3, fontSize: 13),
          ),
        ),
        Expanded(
          child: Text(
            value,
            style: TextStyle(color: paper.ink, fontSize: 14),
          ),
        ),
      ],
    );
  }
}
