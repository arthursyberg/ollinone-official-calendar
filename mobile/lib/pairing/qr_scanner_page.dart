import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

typedef QrScannerBuilder = Widget Function(
  BuildContext context,
  void Function(String rawValue) onScanned,
);

class QrScannerPage extends StatefulWidget {
  const QrScannerPage({super.key, required this.onScanned});

  final void Function(String rawValue) onScanned;

  @override
  State<QrScannerPage> createState() => _QrScannerPageState();
}

class _QrScannerPageState extends State<QrScannerPage> {
  final MobileScannerController _controller = MobileScannerController();
  bool _handled = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    for (final barcode in capture.barcodes) {
      final raw = barcode.rawValue;
      if (raw != null && raw.isNotEmpty) {
        _handled = true;
        widget.onScanned(raw);
        return;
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
        appBar: AppBar(
          backgroundColor: cover.bg,
          foregroundColor: cover.ink,
          title: Text(
            'Scan Hub QR code',
            style: paper.displayStyle(
              fontSize: 20,
              color: cover.ink,
            ),
          ),
          shape: Border(bottom: BorderSide(color: cover.line)),
        ),
        body: Stack(
          children: [
            MobileScanner(
              controller: _controller,
              onDetect: _onDetect,
            ),
            Align(
              alignment: Alignment.bottomCenter,
              child: Container(
                margin: const EdgeInsets.all(20),
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 12,
                ),
                decoration: BoxDecoration(
                  color: cover.bg.withValues(alpha: 0.9),
                  borderRadius: BorderRadius.circular(paper.rLg),
                  border: Border.all(color: cover.line2),
                ),
                child: Text(
                  'Point your camera at the Pairing QR code in your Hub.',
                  style: TextStyle(color: cover.ink, fontSize: 13),
                  textAlign: TextAlign.center,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
