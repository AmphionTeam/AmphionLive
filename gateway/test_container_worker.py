"""Mounted configuration validation and baked interpreter selection for worker containers."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('container_worker', ROOT / 'model_serving/scripts/container_worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class ContainerWorkerTests(unittest.TestCase):
    def test_mounts_are_validated_and_host_python_cannot_override_image_environments(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            token = root / 'token'; token.write_text('x' * 40); token.chmod(0o600)
            model = root / 'weights'; model.mkdir()
            source = root / 'worker.json'
            source.write_text(json.dumps(dict(checkpoint=str(model), registry_token_file=str(token),
                runtime_dir=str(root / 'runtime'), python='/host/python', control_python='/host/control')))
            source.chmod(0o600)
            config = worker.prepare(source)
            effective = json.loads((root / 'runtime/container-worker.json').read_text())
            self.assertEqual(effective['python'], '/opt/model-env/bin/python')
            self.assertEqual(effective['control_python'], '/opt/control-env/bin/python')
            self.assertEqual(config.stat().st_mode & 0o077, 0)
            with patch.dict('os.environ', {'AMPHIONLIVE_WORKER_URL': 'ws://10.2.3.4:8876/internal/mux',
                                         'AMPHIONLIVE_WORKER_NAME': 'gpu-worker-abc123'}):
                worker.prepare(source)
                projected = json.loads((root / 'runtime/container-worker.json').read_text())
                self.assertEqual(projected['worker_url'], 'ws://10.2.3.4:8876/internal/mux')
                self.assertEqual(projected['name'], 'gpu-worker-abc123')
            with patch.dict('os.environ', {'AMPHIONLIVE_WORKER_URL': 'ws://169.254.169.254/internal/mux?secret=x'}):
                with self.assertRaisesRegex(ValueError, 'worker URL'):
                    worker.prepare(source)
            token.chmod(0o644)
            with self.assertRaisesRegex(ValueError, 'Registry token'):
                worker.prepare(source)
            token.chmod(0o600)
            model.rmdir()
            with self.assertRaisesRegex(ValueError, 'checkpoint'):
                worker.prepare(source)

if __name__ == '__main__': unittest.main()
