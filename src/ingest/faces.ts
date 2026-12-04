/** Face detection + embedding types. Implementation lives in faces-onnx.ts. */
export interface FaceDetection {
  /** Bounding box in the derived preview image's pixel space, normalised 0..1. */
  box: [number, number, number, number]; // x, y, w, h
  score: number;
  /** L2-normalised face embedding. */
  embedding: number[];
}
