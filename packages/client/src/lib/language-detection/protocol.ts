/** Messages between the client and the language detection worker. */

export interface DetectionCandidate {
  /** The model's label: a file extension (`ts`, `md`, `sh`, `yaml`, …). */
  languageId: string;
  confidence: number;
}

export interface DetectionRequest {
  id: number;
  content: string;
}

export type DetectionResponse =
  | { id: number; results: DetectionCandidate[] }
  | { id: number; error: string };
