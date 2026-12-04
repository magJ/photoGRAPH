#!/usr/bin/env bash
# Download the local face models (OpenCV Zoo): YuNet detector (MIT) and SFace recogniser (Apache-2.0).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p models
base=https://github.com/opencv/opencv_zoo/raw/main/models
[ -f models/face_detection_yunet_2023mar.onnx ] || curl -sSfL -o models/face_detection_yunet_2023mar.onnx $base/face_detection_yunet/face_detection_yunet_2023mar.onnx
[ -f models/face_recognition_sface_2021dec.onnx ] || curl -sSfL -o models/face_recognition_sface_2021dec.onnx $base/face_recognition_sface/face_recognition_sface_2021dec.onnx
echo "models ready"
