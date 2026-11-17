"""CPU-only trace accounting: annotation ranges must not inflate GPU work."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    'decode_probe', Path(__file__).resolve().parents[1] / 'scripts/benchmark_thinker_decode.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class TraceAccountingTests(unittest.TestCase):
    def test_nested_annotations_and_cpu_ranges_are_excluded(self):
        events = [
            {'cat': 'kernel', 'ph': 'X', 'name': 'nvjet_test', 'dur': 2000},
            {'cat': 'kernel', 'ph': 'X', 'name': 'cublasLt::splitKreduce_kernel', 'dur': 1000},
            {'cat': 'kernel', 'ph': 'X', 'name': 'direct_copy_kernel', 'dur': 1000},
            {'cat': 'gpu_user_annotation', 'ph': 'X', 'name': 'stage.mlp', 'dur': 90000},
            {'cat': 'cpu_op', 'ph': 'X', 'name': 'aten::mm', 'dur': 80000},
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'trace.json'
            path.write_text(json.dumps({'traceEvents': events}))
            result = probe.summarize_trace(path, 2)
        self.assertEqual(result['summed_kernel_ms_per_step'], 2.0)
        self.assertEqual(result['kernels_per_step'], 1.5)
        self.assertEqual(result['groups']['matrix_kernels']['fraction'], .5)
        self.assertAlmostEqual(sum(x['fraction'] for x in result['groups'].values()), 1.)
        self.assertNotIn('stage.mlp', [x['name'] for x in result['top_kernels']])


if __name__ == '__main__':
    unittest.main()
