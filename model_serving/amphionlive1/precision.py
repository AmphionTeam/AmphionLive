"""Select half precision once at server startup. Turing has native FP16 Tensor Cores."""
import os

import torch

_name = os.environ.get("AMPHIONLIVE_CUDA_DTYPE", "bfloat16")
if _name not in ("bfloat16", "float16"):
    raise ValueError("AMPHIONLIVE_CUDA_DTYPE must be bfloat16 or float16")
CUDA_DTYPE = getattr(torch, _name)
