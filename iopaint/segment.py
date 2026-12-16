"""
Automatic selections for Immerse's masks, next to IOPaint in the same container (shares its PyTorch).

  POST /segment  {"image": <base64 JPEG/PNG>, "kind": "subject" | "sky" | "people"}
    → {"w", "h", "masks": [{"label", "score", "box": [x0, y0, x1, y1], "area", "png": <base64 grey PNG>}]}

  subject  ISNet (ONNX): the main subject(s), soft edges (salient object segmentation)
  sky      Mask2Former (COCO panoptic): everything classed as sky
  people   Mask2Former: one mask per person, largest first

Models are downloaded on first use into HF_HOME (/models) and dropped again after a few idle minutes,
so the container only holds them while masks are being made.
"""
import base64
import gc
import io
import os
import threading
import time

import numpy as np
import torch
import torch.nn.functional as F
from fastapi import FastAPI, HTTPException
from PIL import Image
from pydantic import BaseModel

torch.set_num_threads(int(os.environ.get("THREADS", "2")))

PANOPTIC = os.environ.get("PANOPTIC_MODEL", "facebook/mask2former-swin-tiny-coco-panoptic")
# ISNet (general use, Apache 2.0) as published with rembg: good edges, ~0.7 s and < 1 GB on a CPU
SUBJECT_URL = os.environ.get("SUBJECT_MODEL_URL", "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx")
MODEL_DIR = os.environ.get("XDG_CACHE_HOME", "/models")
IDLE_S = int(os.environ.get("SEGMENT_IDLE", "180"))
PAN_EDGE = 640       # short edge for the panoptic model
SUBJ_SIZE = 1024     # ISNet input (square)

app = FastAPI()
lock = threading.Lock()
models: dict = {}
last_use = time.time()


def _janitor():
    while True:
        time.sleep(30)
        with lock:
            if models and time.time() - last_use > IDLE_S:
                models.clear()
                gc.collect()


threading.Thread(target=_janitor, daemon=True).start()


def _prefetch():
    """downloads the panoptic model once at start (not loaded), so the first selection is not slow"""
    try:
        from huggingface_hub import snapshot_download

        snapshot_download(PANOPTIC, allow_patterns=["*.json", "*.safetensors"])
    except Exception as e:  # offline: tried again on first use
        print("segment: prefetch failed:", e, flush=True)


threading.Thread(target=_prefetch, daemon=True).start()


def panoptic():
    if "pan" not in models:
        from transformers import AutoImageProcessor, Mask2FormerForUniversalSegmentation

        proc = AutoImageProcessor.from_pretrained(PANOPTIC)
        model = Mask2FormerForUniversalSegmentation.from_pretrained(PANOPTIC).eval()
        models["pan"] = (proc, model)
    return models["pan"]


def subject_model():
    if "subj" not in models:
        import urllib.request

        import onnxruntime as ort

        f = os.path.join(MODEL_DIR, "segment", os.path.basename(SUBJECT_URL))
        if not os.path.exists(f):
            os.makedirs(os.path.dirname(f), exist_ok=True)
            urllib.request.urlretrieve(SUBJECT_URL, f + ".part")
            os.replace(f + ".part", f)
        opt = ort.SessionOptions()
        opt.intra_op_num_threads = torch.get_num_threads()
        # without the arena the run needs a fraction of the memory (several GB otherwise)
        opt.enable_cpu_mem_arena = False
        opt.enable_mem_pattern = False
        models["subj"] = ort.InferenceSession(f, opt, providers=["CPUExecutionProvider"])
    return models["subj"]


def png(m: np.ndarray) -> str:
    """float mask 0…1 → base64 grey PNG"""
    b = io.BytesIO()
    Image.fromarray(np.clip(m * 255 + 0.5, 0, 255).astype(np.uint8), "L").save(b, "PNG", optimize=True)
    return base64.b64encode(b.getvalue()).decode()


def box(m: np.ndarray):
    ys, xs = np.nonzero(m > 0.5)
    if not len(xs):
        return None
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def run_panoptic(img: Image.Image):
    proc, model = panoptic()
    w, h = img.size
    s = PAN_EDGE / min(w, h)
    sw, sh = max(32, round(w * s / 32) * 32), max(32, round(h * s / 32) * 32)
    x = torch.from_numpy(np.asarray(img.resize((sw, sh), Image.BICUBIC), dtype=np.float32) / 255.0).permute(2, 0, 1)
    mean = torch.tensor(proc.image_mean).view(3, 1, 1)
    std = torch.tensor(proc.image_std).view(3, 1, 1)
    with torch.inference_mode():
        out = model(pixel_values=((x - mean) / std)[None])
    probs = out.class_queries_logits[0].softmax(-1)[:, :-1]          # Q × C (without "no object")
    score, cls = probs.max(-1)
    masks = out.masks_queries_logits[0].sigmoid()                     # Q × h/4 × w/4
    masks = F.interpolate(masks[None], size=(h, w), mode="bilinear", align_corners=False)[0]
    return score, cls, masks, model.config.id2label


@app.get("/health")
def health():
    return {"ok": True, "loaded": list(models)}


class Req(BaseModel):
    image: str
    kind: str


@app.post("/segment")
def segment(req: Req):
    global last_use
    if req.kind not in ("subject", "sky", "people"):
        raise HTTPException(400, "unknown kind")
    try:
        img = Image.open(io.BytesIO(base64.b64decode(req.image))).convert("RGB")
    except Exception:
        raise HTTPException(400, "bad image")
    w, h = img.size
    with lock:
        last_use = time.time()
        out = []
        if req.kind == "subject":
            sess = subject_model()
            x = np.asarray(img.resize((SUBJ_SIZE, SUBJ_SIZE), Image.BICUBIC), dtype=np.float32) / 255.0
            x = (x - 0.5).transpose(2, 0, 1)[None].astype(np.float32)
            pred = torch.from_numpy(sess.run(None, {sess.get_inputs()[0].name: x})[0][:, :1]).float()
            pred = (pred - pred.min()) / (pred.max() - pred.min() + 1e-8)
            m = F.interpolate(pred.reshape(1, 1, *pred.shape[-2:]), size=(h, w), mode="bilinear", align_corners=False)[0, 0].numpy()
            b = box(m)
            if b:
                out.append({"label": "subject", "score": 1.0, "box": b, "area": float((m > 0.5).mean()), "png": png(m)})
        else:
            score, cls, masks, labels = run_panoptic(img)
            names = [labels[int(c)] for c in cls]
            if req.kind == "sky":
                keep = [i for i, n in enumerate(names) if n.startswith("sky") and score[i] > 0.3]
                if keep:
                    # soft union, weighted by how sure the model is about each part
                    m = torch.stack([masks[i] * min(1.0, float(score[i]) / 0.7) for i in keep]).amax(0).numpy()
                    b = box(m)
                    if b:
                        out.append({"label": "sky", "score": float(max(score[i] for i in keep)), "box": b, "area": float((m > 0.5).mean()), "png": png(m)})
            else:
                cand = sorted([i for i, n in enumerate(names) if n == "person" and score[i] > 0.6], key=lambda i: -float(score[i]))
                taken: list = []
                for i in cand:
                    m = masks[i]
                    hard = m > 0.5
                    a = int(hard.sum())
                    if a < 64:
                        continue
                    # the same person found twice: keep the more confident one
                    if any(int((hard & t).sum()) > 0.5 * min(a, int(t.sum())) for t in taken):
                        continue
                    taken.append(hard)
                    mn = m.numpy()
                    out.append({"label": "person", "score": float(score[i]), "box": box(mn), "area": float(a / (w * h)), "png": png(mn)})
                out.sort(key=lambda o: -o["area"])
        last_use = time.time()
    return {"w": w, "h": h, "masks": out}
