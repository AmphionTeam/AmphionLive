"""The fused RMSNorm must reproduce the transformers math, and stay opt-in.

The CPU path is exact; the CUDA kernel keeps fp32 accumulation, so the only difference
from the eager chain is where bf16 rounding happens (one rounding instead of two for the
gated variant). These tests bound that difference instead of assuming it is zero.
"""
import unittest

import torch

from amphionlive1 import fused_norm


def _classes():
    from transformers.models.qwen3_5 import modeling_qwen3_5 as module
    return module


def _cuda_ready(test):
    """Skip instead of erroring when the card is absent, has no triton, or is fully used."""
    if not (torch.cuda.is_available() and fused_norm._TRITON):
        test.skipTest('needs CUDA + triton')
    try:
        torch.empty(1024, device='cuda')
    except (torch.OutOfMemoryError, RuntimeError):
        test.skipTest('GPU is fully used by a serving instance; run on a free card')


class FusedNormTests(unittest.TestCase):
    def test_cpu_fallback_matches_reference(self):
        x = torch.randn(3, 1, 4096)
        w = torch.randn(4096)
        self.assertTrue(torch.allclose(fused_norm.rms_norm(x, w, 1e-6), fused_norm._reference(x, w, 1e-6)))
        gate = torch.randn(3, 1, 4096)
        self.assertTrue(torch.allclose(fused_norm.rms_norm_gated(x, w, gate, 1e-6),
                                       fused_norm._reference(x, w, 1e-6, gate)))

    def test_install_is_idempotent_and_reversible(self):
        _cuda_ready(self)
        module = _classes()
        before = module.Qwen3_5RMSNorm.forward
        if not fused_norm.install():
            self.skipTest('fused norm unavailable in this environment')
        try:
            self.assertTrue(fused_norm.installed())
            patched = module.Qwen3_5RMSNorm.forward
            fused_norm.install()
            self.assertIs(module.Qwen3_5RMSNorm.forward, patched)
        finally:
            fused_norm.uninstall()
        self.assertIs(module.Qwen3_5RMSNorm.forward, before)
        self.assertFalse(fused_norm.installed())

    def test_plain_norm_matches_eager_chain(self):
        _cuda_ready(self)
        module = _classes()
        original = module.Qwen3_5RMSNorm.forward
        # (2, 1, 4096) is the hidden state; (1, 1, 16, 256) is the per-head q/k norm.
        for shape in ((2, 1, 4096), (1, 1, 16, 256)):
            norm_head = module.Qwen3_5RMSNorm(shape[-1]).cuda().to(torch.bfloat16)
            with torch.no_grad():
                norm_head.weight.normal_()  # non-trivial zero-centred gamma
            x = torch.randn(*shape, device='cuda', dtype=torch.bfloat16)
            reference = original(norm_head, x)
            self.assertTrue(fused_norm.install())
            try:
                got = module.Qwen3_5RMSNorm.forward(norm_head, x)
            finally:
                fused_norm.uninstall()
            self.assertEqual(got.shape, reference.shape)
            self.assertEqual(got.dtype, reference.dtype)
            gap = (got.float() - reference.float()).abs().max().item()
            same = (got == reference).float().mean().item()
            self.assertLessEqual(gap, 0.03, f'max gap {gap} on {shape}')
            self.assertGreaterEqual(same, 0.98, f'only {same:.3f} bit-identical on {shape}')

    def test_gated_norm_matches_eager_chain(self):
        _cuda_ready(self)
        module = _classes()
        original = module.Qwen3_5RMSNormGated.forward
        norm = module.Qwen3_5RMSNormGated(128).cuda().to(torch.bfloat16)
        with torch.no_grad():
            norm.weight.normal_()
        # The serving path reshapes to (-1, head_v_dim) before the norm.
        x = torch.randn(8, 128, device='cuda', dtype=torch.bfloat16)
        gate = torch.randn(8, 128, device='cuda', dtype=torch.bfloat16)
        reference = original(norm, x, gate)
        self.assertTrue(fused_norm.install())
        try:
            got = module.Qwen3_5RMSNormGated.forward(norm, x, gate)
        finally:
            fused_norm.uninstall()
        # Both roundings of the eager chain are reproduced, so this must be exact, not close:
        # a single ulp can flip a greedy argmax and change the spoken wording.
        self.assertTrue(torch.equal(got, reference),
                        f'max gap {(got.float() - reference.float()).abs().max().item()}')

    def test_gamma_cache_rebuilds_after_weight_load(self):
        _cuda_ready(self)
        module = _classes()
        norm = module.Qwen3_5RMSNorm(256).cuda().to(torch.bfloat16)
        x = torch.randn(1, 1, 256, device='cuda', dtype=torch.bfloat16)
        self.assertTrue(fused_norm.install())
        try:
            first = module.Qwen3_5RMSNorm.forward(norm, x).clone()
            with torch.no_grad():
                norm.weight.add_(1.0)
            second = module.Qwen3_5RMSNorm.forward(norm, x)
        finally:
            fused_norm.uninstall()
        self.assertFalse(torch.equal(first, second), 'cached gamma ignored a weight update')


if __name__ == '__main__':
    unittest.main()
