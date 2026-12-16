import 'dart:async';

import 'package:multicast_dns/multicast_dns.dart';

class DiscoveredDesktop {
  final String name;
  final String ip;
  final int port;

  DiscoveredDesktop({required this.name, required this.ip, required this.port});

  @override
  String toString() => 'DiscoveredDesktop(name: $name, ip: $ip, port: $port)';
}

class DiscoveryService {
  /// mDNS service type advertised by the desktop app.
  /// Note the case: Bonsoir / Avahi service types are case-sensitive, and the
  /// desktop (and iOS Bonjour) use `_TetherCam._tcp`.
  static const String serviceType = '_TetherCam._tcp.local';

  /// Discovers TetherCam desktops on the local network via mDNS.
  ///
  /// Emits each desktop as soon as its PTR/SRV/A records resolve and then
  /// keeps listening until the caller cancels the subscription.
  Stream<DiscoveredDesktop> findDesktops({Duration? timeout}) async* {
    final MDnsClient client = MDnsClient();
    final seen = <String>{};
    try {
      await client.start();
      await for (final PtrResourceRecord ptr in client.lookup<PtrResourceRecord>(
        ResourceRecordQuery.serverPointer(serviceType),
        timeout: timeout ?? const Duration(seconds: 20),
      )) {
        final instanceName = ptr.domainName.split('.').first;
        await for (final SrvResourceRecord srv
            in client.lookup<SrvResourceRecord>(
              ResourceRecordQuery.service(ptr.domainName),
              timeout: const Duration(seconds: 5),
            )) {
          await for (final IPAddressResourceRecord ip
              in client.lookup<IPAddressResourceRecord>(
                ResourceRecordQuery.addressIPv4(srv.target),
                timeout: const Duration(seconds: 5),
              )) {
            final address = ip.address.address;
            if (address.startsWith('169.254.')) continue;
            final key = '$address:${srv.port}';
            if (!seen.add(key)) continue;
            yield DiscoveredDesktop(
              name: instanceName.replaceAll('-', ' '),
              ip: address,
              port: srv.port,
            );
          }
        }
      }
    } finally {
      client.stop();
    }
  }
}
