#!/usr/bin/env python3
"""Deploy only liveapi's renewed TLS Secret through the existing private TKE runner."""
import argparse
import base64
import json
import os
import shlex
from pathlib import Path
import ssl
import subprocess
import tempfile
import time


def api(action, payload, service='tat'):
    fd, filename = tempfile.mkstemp(prefix='amphionlive-tls-', suffix='.json')
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(payload, stream)
        result = subprocess.run(['/usr/local/bin/tccli', service, action, '--region', 'ap-guangzhou',
                                 '--cli-input-json', 'file://' + filename], capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(service + ' request failed; inspect operator credentials and service status')
        return json.loads(result.stdout)
    finally:
        os.unlink(filename)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cert', required=True)
    parser.add_argument('--key', required=True)
    args = parser.parse_args()
    cert, key = Path(args.cert), Path(args.key)
    if key.stat().st_mode & 0o077:
        raise SystemExit('TLS private key must have mode 0600')
    metadata = ssl._ssl._test_decode_cert(str(cert))
    if ('DNS', 'liveapi.amphiondev.com') not in metadata.get('subjectAltName', ()):
        raise SystemExit('Certificate does not cover liveapi.amphiondev.com')
    if ssl.cert_time_to_seconds(metadata['notAfter']) <= time.time() + 86400:
        raise SystemExit('Certificate must remain valid for at least one day')
    uploaded = api('UploadCertificate', {'CertificatePublicKey': cert.read_text(),
        'CertificatePrivateKey': key.read_text(), 'CertificateType': 'SVR',
        'Alias': 'amphionlive-liveapi', 'Repeatable': False}, service='ssl')
    certificate_id = uploaded.get('CertificateId') or uploaded.get('RepeatCertId')
    if not isinstance(certificate_id, str) or not certificate_id.isalnum():
        raise SystemExit('Certificate upload did not return a valid certificate ID')
    secret_name = 'liveapi-tls-' + certificate_id.lower()
    patch = json.dumps({'spec': {'tls': [{'hosts': ['liveapi.amphiondev.com'], 'secretName': secret_name}]}})
    kube = 'kubectl --kubeconfig /root/.kube/amphionlive-prod --server=https://172.16.48.16 --tls-server-name=cls-17eyrdg2.ccs.tencent-cloud.com'
    command = ('set -eu\numask 077\n' + kube + ' create secret generic ' + secret_name +
        ' -n amphionlive-gateway --from-literal=qcloud_cert_id=' + certificate_id +
        ' --dry-run=client -o json | ' + kube + ' apply -f -\n' + kube +
        ' patch ingress gateway -n amphionlive-gateway --type=merge -p ' +
        shlex.quote(patch) + '\n')
    result = api('RunCommand', {'InstanceIds': ['ins-makva418'], 'Content': base64.b64encode(command.encode()).decode(),
        'CommandType': 'SHELL', 'CommandName': 'amphionlive-liveapi-tls-renewal', 'Timeout': 60, 'SaveCommand': False})
    invocation = result['InvocationId']
    for _ in range(30):
        status = api('DescribeInvocationTasks', {'Filters': [{'Name': 'invocation-id', 'Values': [invocation]}], 'HideOutput': True})
        tasks = status.get('InvocationTaskSet', [])
        if tasks and tasks[0].get('TaskStatus') in ('SUCCESS', 'FAILED', 'TIMEOUT', 'CANCELLED'):
            if tasks[0]['TaskStatus'] != 'SUCCESS':
                raise SystemExit('TLS renewal deployment failed: ' + tasks[0]['TaskStatus'] + ' (' + invocation + ')')
            print('Updated ' + secret_name + ' and dedicated Ingress; qcloud_cert_id=' + certificate_id + '; expires ' + metadata['notAfter'])
            return
        time.sleep(2)
    raise SystemExit('TLS renewal deployment is still pending: ' + invocation)


if __name__ == '__main__':
    main()
