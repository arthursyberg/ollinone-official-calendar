import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/pairing_uri.dart';
import 'package:ollinone_calendar/pairing/qr_scanner_page.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

class PairingScreen extends StatefulWidget {
  const PairingScreen({
    super.key,
    required this.oidcClient,
    required this.deviceName,
    required this.onPaired,
    this.initialNotice,
    this.qrScannerBuilder,
  });

  final OidcClient oidcClient;
  final String deviceName;
  final ValueChanged<PairingSession> onPaired;
  final String? initialNotice;
  final QrScannerBuilder? qrScannerBuilder;

  @override
  State<PairingScreen> createState() => _PairingScreenState();
}

class _PairingScreenState extends State<PairingScreen> {
  final TextEditingController _hubController = TextEditingController();
  Uri? _pendingHubUrl;
  String? _error;
  String? _notice;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _notice = widget.initialNotice;
  }

  @override
  void didUpdateWidget(covariant PairingScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialNotice != oldWidget.initialNotice &&
        widget.initialNotice != null) {
      _notice = widget.initialNotice;
    }
  }

  @override
  void dispose() {
    _hubController.dispose();
    super.dispose();
  }

  void _applyValidation(PairingUrlResult result) {
    setState(() {
      _notice = null;
      if (result.isOk) {
        _pendingHubUrl = result.hubUrl;
        _error = null;
      } else {
        _pendingHubUrl = null;
        _error = result.error;
      }
    });
  }

  Future<void> _openQrScanner() async {
    String? scanned;
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (routeContext) {
          void handleScanned(String raw) {
            scanned = raw;
            Navigator.of(routeContext).pop();
          }

          final builder = widget.qrScannerBuilder;
          if (builder != null) {
            return builder(routeContext, handleScanned);
          }
          return QrScannerPage(onScanned: handleScanned);
        },
      ),
    );
    if (!mounted || scanned == null) return;
    _applyValidation(parsePairingQr(scanned!));
  }

  void _submitManualUrl() {
    _applyValidation(parseManualHubUrl(_hubController.text));
  }

  Future<void> _signInOnHub() async {
    final hubUrl = _pendingHubUrl;
    if (hubUrl == null || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final session = await widget.oidcClient.signIn(
        hubUrl: hubUrl,
        deviceName: widget.deviceName,
      );
      if (!mounted) return;
      widget.onPaired(session);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
      });
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cover = CoverTheme.of(context);
    final paper = StudioPaperTheme.of(context);

    return CoverScope(
      child: Scaffold(
        backgroundColor: cover.bg,
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        _BrandMark(paper: paper, cover: cover),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Text(
                            'OllinOne Calendar',
                            style: paper.displayStyle(
                              fontSize: 26,
                              fontWeight: FontWeight.w600,
                              color: cover.ink,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Text(
                      'Connect this phone to your household OllinOne Hub.',
                      style: TextStyle(color: cover.ink2, fontSize: 15),
                    ),
                    const SizedBox(height: 24),
                    if (_notice != null) ...[
                      _CoverNotice(
                        message: _notice!,
                        background: cover.accentTint,
                        border: cover.accent,
                        foreground: cover.ink,
                        radius: paper.r,
                      ),
                      const SizedBox(height: 16),
                    ],
                    if (_error != null) ...[
                      _CoverNotice(
                        message: _error!,
                        background: const Color(0xFF3A1620),
                        border: const Color(0xFFFF7D86),
                        foreground: const Color(0xFFFFD8DC),
                        radius: paper.r,
                      ),
                      const SizedBox(height: 16),
                    ],
                    if (_pendingHubUrl != null)
                      _HubConfirmationCard(
                        hubUrl: _pendingHubUrl!,
                        busy: _busy,
                        cover: cover,
                        paper: paper,
                        onConfirm: _signInOnHub,
                        onCancel: () {
                          setState(() {
                            _pendingHubUrl = null;
                            _error = null;
                          });
                        },
                      )
                    else ...[
                      FilledButton.icon(
                        onPressed: _openQrScanner,
                        icon: const Icon(Icons.qr_code_scanner),
                        label: const Text('Scan QR code'),
                      ),
                      const SizedBox(height: 20),
                      Row(
                        children: [
                          Expanded(child: Divider(color: cover.line)),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Text(
                              'or enter Hub address',
                              style: TextStyle(
                                color: cover.ink3,
                                fontSize: 12,
                              ),
                            ),
                          ),
                          Expanded(child: Divider(color: cover.line)),
                        ],
                      ),
                      const SizedBox(height: 16),
                      TextField(
                        controller: _hubController,
                        keyboardType: TextInputType.url,
                        autocorrect: false,
                        textInputAction: TextInputAction.go,
                        onSubmitted: (_) => _submitManualUrl(),
                        style: TextStyle(color: cover.ink),
                        decoration: const InputDecoration(
                          labelText: 'Hub address',
                          hintText: 'hub.example.com',
                        ),
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton(
                        onPressed: _submitManualUrl,
                        child: const Text('Continue'),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _HubConfirmationCard extends StatelessWidget {
  const _HubConfirmationCard({
    required this.hubUrl,
    required this.busy,
    required this.cover,
    required this.paper,
    required this.onConfirm,
    required this.onCancel,
  });

  final Uri hubUrl;
  final bool busy;
  final CoverTheme cover;
  final StudioPaperTheme paper;
  final VoidCallback onConfirm;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: cover.surface,
        borderRadius: BorderRadius.circular(paper.rLg),
        border: Border.all(color: cover.line2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Confirm your Hub',
            style: paper.displayStyle(
              fontSize: 19,
              color: cover.ink,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'You are about to sign in on:',
            style: TextStyle(color: cover.ink2, fontSize: 13),
          ),
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: cover.surface2,
              borderRadius: BorderRadius.circular(paper.rSm),
              border: Border.all(color: cover.line),
            ),
            child: Text(
              hubUrl.toString(),
              style: TextStyle(
                color: cover.ink,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: busy ? null : onConfirm,
            child: busy
                ? SizedBox(
                    height: 18,
                    width: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: cover.accentInk,
                    ),
                  )
                : const Text('Sign in on Hub'),
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            onPressed: busy ? null : onCancel,
            child: const Text('Change Hub'),
          ),
        ],
      ),
    );
  }
}

class _CoverNotice extends StatelessWidget {
  const _CoverNotice({
    required this.message,
    required this.background,
    required this.border,
    required this.foreground,
    required this.radius,
  });

  final String message;
  final Color background;
  final Color border;
  final Color foreground;
  final double radius;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: border),
      ),
      child: Text(
        message,
        style: TextStyle(color: foreground, fontSize: 13),
      ),
    );
  }
}

class _BrandMark extends StatelessWidget {
  const _BrandMark({required this.paper, required this.cover});

  final StudioPaperTheme paper;
  final CoverTheme cover;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 34,
      height: 36,
      decoration: BoxDecoration(
        color: const Color(0xFFFFFFFF),
        borderRadius: BorderRadius.circular(paper.rSm),
        border: Border.all(color: cover.line2),
      ),
      child: Column(
        children: [
          Container(
            height: 10,
            decoration: BoxDecoration(
              color: cover.accent,
              borderRadius: BorderRadius.vertical(
                top: Radius.circular(paper.rXs),
              ),
            ),
          ),
          Expanded(
            child: Center(
              child: Text(
                '31',
                style: paper.displayStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: const Color(0xFF141A24),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
