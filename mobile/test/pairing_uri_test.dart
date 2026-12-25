import 'package:flutter_test/flutter_test.dart';
import 'package:ollinone_calendar/pairing/pairing_uri.dart';

void main() {
  group('parsePairingQr', () {
    test('accepts valid ollinone://pair QR with Calendar app id', () {
      final result = parsePairingQr(
        'ollinone://pair?hub=https%3A%2F%2Fhub.example.com%2F&app=fyi.ollinone.calendar',
      );
      expect(result.isOk, isTrue);
      expect(result.hubUrl.toString(), 'https://hub.example.com');
    });

    test('accepts http local Hub QR with port', () {
      final result = parsePairingQr(
        'ollinone://pair?hub=http://192.168.1.10:8080/&app=fyi.ollinone.calendar',
      );
      expect(result.isOk, isTrue);
      expect(result.hubUrl.toString(), 'http://192.168.1.10:8080');
    });

    test('rejects QR for a different app', () {
      final result = parsePairingQr(
        'ollinone://pair?hub=https://hub.example.com&app=fyi.ollinone.notes',
      );
      expect(result.isOk, isFalse);
      expect(result.error, contains('Calendar'));
    });

    test('rejects QR missing app parameter', () {
      final result = parsePairingQr(
        'ollinone://pair?hub=https://hub.example.com',
      );
      expect(result.isOk, isFalse);
    });

    test('rejects QR missing hub parameter', () {
      final result = parsePairingQr(
        'ollinone://pair?app=fyi.ollinone.calendar',
      );
      expect(result.isOk, isFalse);
    });

    test('rejects non-pairing ollinone URI', () {
      final result = parsePairingQr(
        'ollinone://other?hub=https://hub.example.com&app=fyi.ollinone.calendar',
      );
      expect(result.isOk, isFalse);
    });
  });

  group('parseManualHubUrl', () {
    test('accepts https URL and strips trailing slash', () {
      final result = parseManualHubUrl('https://hub.example.com/');
      expect(result.isOk, isTrue);
      expect(result.hubUrl.toString(), 'https://hub.example.com');
    });

    test('defaults bare hostname to https', () {
      final result = parseManualHubUrl('hub.example.com');
      expect(result.isOk, isTrue);
      expect(result.hubUrl.toString(), 'https://hub.example.com');
    });

    test('preserves http scheme for local testing', () {
      final result = parseManualHubUrl('http://localhost:8080');
      expect(result.isOk, isTrue);
      expect(result.hubUrl.toString(), 'http://localhost:8080');
    });

    test('rejects empty or invalid input', () {
      expect(parseManualHubUrl('   ').isOk, isFalse);
      expect(parseManualHubUrl('ftp://hub.example.com').isOk, isFalse);
      expect(parseManualHubUrl('not a url').isOk, isFalse);
    });
  });
}
