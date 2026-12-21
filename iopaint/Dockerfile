# syntax=docker/dockerfile:1
# IOPaint (https://github.com/Sanster/IOPaint) on the CPU for Immerse's AI retouching:
#   LaMa removes objects, SAM 2.1 (tiny) selects an object from a tap.
#   segment.py (port 8081) makes the automatic mask selections: subject (ISNet), sky and people (Mask2Former).
# Models are downloaded on first start into /models (volume), roughly 350 MB.
FROM python:3.11-slim
ENV PIP_NO_CACHE_DIR=1 PYTHONUNBUFFERED=1 \
    XDG_CACHE_HOME=/models HF_HOME=/models/huggingface TORCH_HOME=/models/torch
ARG IOPAINT_VERSION=1.6.0
# Every package is pinned (constraints.txt): a rebuild, e.g. after a new base image, must not pull newer versions.
# torch 2.16 removed torch.jit.script, which SAM 2 needs -> IOPaint crashed on every start.
COPY constraints.txt /app/constraints.txt
RUN pip install -c /app/constraints.txt torch torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install -c /app/constraints.txt "iopaint==${IOPAINT_VERSION}" \
 # headless OpenCV: no GUI libraries needed in the container
 && pip uninstall -y opencv-python && pip install -c /app/constraints.txt opencv-python-headless \
 # automatic selections for masks (segment.py)
 && pip install -c /app/constraints.txt onnxruntime scipy \
 # fail the build (old image keeps running) instead of a container that crashes on start
 && python -c "import torch; torch.jit.script; from iopaint.plugins.segment_anything2.utils.transforms import SAM2Transforms; SAM2Transforms(1024, 0.0); import cv2, onnxruntime, scipy"
VOLUME /models
COPY segment.py /app/segment.py
EXPOSE 8080 8081
# EXTRA_MODELS are downloaded at start (once, into /models) so the app can switch to them
ENV MODEL=lama EXTRA_MODELS=mat SEG_MODEL=sam2_1_tiny THREADS=2
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/v1/model', timeout=4)" || exit 1
CMD (cd /app && OMP_NUM_THREADS=$THREADS python -m uvicorn segment:app --host 0.0.0.0 --port 8081 --log-level warning &) ; \
    for m in $EXTRA_MODELS; do iopaint download --model "$m" --model-dir /models || true; done; \
    export OMP_NUM_THREADS=$THREADS; exec iopaint start --host 0.0.0.0 --port 8080 --device cpu --model "$MODEL" --model-dir /models \
    --enable-interactive-seg --interactive-seg-model "$SEG_MODEL" --interactive-seg-device cpu
