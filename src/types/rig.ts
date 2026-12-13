export type PartRole =
  | 'back_hair'
  | 'twin_tail_r'
  | 'twin_tail_l'
  | 'arm_r'
  | 'arm_l'
  | 'body'
  | 'neck_shadow'
  | 'ear_r'
  | 'ear_l'
  | 'head_base'
  | 'nose'
  | 'eye_r_sclera'
  | 'eye_l_sclera'
  | 'eye_r_iris'
  | 'eye_l_iris'
  | 'eye_r_highlight_sub'
  | 'eye_l_highlight_sub'
  | 'eye_r_highlight_main'
  | 'eye_l_highlight_main'
  | 'eye_r_lashes_lower'
  | 'eye_l_lashes_lower'
  | 'eye_r_lashes_upper'
  | 'eye_l_lashes_upper'
  | 'eye_r_crease'
  | 'eye_l_crease'
  | 'eye_r_closed'
  | 'eye_l_closed'
  | 'mouth_cavity'
  | 'mouth_tongue'
  | 'mouth_teeth'
  | 'mouth_lip_open'
  | 'mouth_pout'
  | 'mouth_closed'
  | 'brow_r'
  | 'brow_l'
  | 'hair_side_r'
  | 'hair_side_l'
  | 'front_hair'
  | 'ahoge'
  | 'accessory'
  | 'custom';

export type PartGroup = 'hair' | 'body' | 'head' | 'face' | 'accessory';

export interface PixelBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point2D {
  x: number; // Normalized [0..1]
  y: number; // Normalized [0..1]
}

export interface RectNorm {
  x: number; // Center x [0..1]
  y: number; // Center y [0..1]
  w: number; // Width [0..1]
  h: number; // Height [0..1]
}

/**
 * Live2D Cubism standard L/R convention:
 * - L (Left)  = Character's Left  (Viewer's RIGHT side, x > 0.5)
 * - R (Right) = Character's Right (Viewer's LEFT side,  x < 0.5)
 */
export interface AvatarLandmarks {
  headPivot: Point2D; // Neck-to-head rotation pivot
  neckPivot: Point2D; // Base of neck / spine pivot
  headCenter: Point2D; // Center of face oval
  faceRadius: { rx: number; ry: number };
  eyeR: RectNorm; // Viewer's left eye (character's right)
  eyeL: RectNorm; // Viewer's right eye (character's left)
  nose: Point2D;
  mouth: RectNorm;
  browR: { x: number; y: number; w: number };
  browL: { x: number; y: number; w: number };
  earR: Point2D;
  earL: Point2D;
  cheekR: Point2D;
  cheekL: Point2D;
  bustCenter: RectNorm;
  hairRootR: Point2D; // Viewer's left hair root
  hairRootL: Point2D; // Viewer's right hair root
  bangsRoot: Point2D;
  /** True only if character actually has long back hair behind torso/shoulders; false for twin-tail/short nape hair. */
  hasLongBackHair?: boolean;
}

export interface DynamicZRule {
  param: 'angleX' | 'angleY';
  threshold: number;
  direction: 'gt' | 'lt';
  zOffset: number;
}

export type KeyformSlot = 'left' | 'right' | 'up' | 'down';

export interface KeyformOffset {
  offsetX?: number;
  offsetY?: number;
  scale?: number;
}

export interface RigPart {
  id: string;
  name: string;
  role: PartRole;
  group: PartGroup;
  imageUrl: string;
  zIndex: number;
  visible: boolean;
  opacity: number;
  depth: number; // Negative = behind face, Positive = foreground
  pivot: Point2D; // Normalized [0..1]
  /** Tight bounding box in model canvas pixel coordinates (matching cropped PNG). */
  bounds: PixelBounds;
  meshCols: number;
  meshRows: number;
  physicsWeight: number;
  followHead: number;
  /** Optional part ID whose deformed alpha writes to WebGL2 stencil buffer to clip this part. */
  clipBy?: string;
  /** When true, inverts the clipping mask (draws outside the mask silhouette instead of inside). */
  invertMask?: boolean;
  /** Optional angle-driven dynamic draw order rule (Live2D Dynamic Draw Order). */
  dynamicZ?: DynamicZRule;
  /** Optional user fine-tune pixel offsets & uniform scale (e.g. from Hair Fit Adjuster). */
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  /** Optional multi-angle keyform calibration offsets; 4 diagonal corners are bilinearly synthesized automatically. */
  keyformOffsets?: Partial<Record<KeyformSlot, KeyformOffset>>;
  /** True when the imageUrl is full-canvas (needs bounds auto-crop on load). */
  fullCanvas?: boolean;
  source: 'nano-banana-3' | 'micro-split' | 'psd-import' | 'local-smart' | 'preset';
  promptHint?: string;
}

export interface AvatarModel {
  id: string;
  name: string;
  version: string;
  sourceImageUrl: string;
  width: number;
  height: number;
  parts: RigPart[];
  landmarks: AvatarLandmarks;
  createdWith: 'nano-banana-3' | 'psd-import' | 'local-smart' | 'preset';
  createdAt: number;
  modelNote?: string;
}

export interface RigParams {
  // Head 3D orientation (degrees)
  angleX: number; // -30 .. 30 (Yaw)
  angleY: number; // -30 .. 30 (Pitch)
  angleZ: number; // -30 .. 30 (Roll)

  // Body 3D orientation & breathing
  bodyAngleX: number; // -15 .. 15
  bodyAngleY: number; // -10 .. 10
  bodyAngleZ: number; // -12 .. 12
  bodyPosY: number; // -1 .. 1 (subtle vertical float / mocap Y translation)
  armL: number; // -1 .. 1 (character left / viewer right arm sway)
  armR: number; // -1 .. 1 (character right / viewer left arm sway)
  breath: number; // 0 .. 1

  // Eyes (Live2D L = character left / viewer right, R = character right / viewer left)
  eyeLOpen: number; // 0 .. 1.25
  eyeROpen: number; // 0 .. 1.25
  eyeLSmile: number; // 0 .. 1
  eyeRSmile: number; // 0 .. 1
  eyeBallX: number; // -1 .. 1
  eyeBallY: number; // -1 .. 1
  eyeSparkle: number; // 0 .. 1

  // Independent Eyebrows
  browLY: number; // -1 .. 1
  browRY: number; // -1 .. 1
  browLAngle: number; // -1 .. 1
  browRAngle: number; // -1 .. 1
  browLForm: number; // -1 .. 1
  browRForm: number; // -1 .. 1

  // Mouth (5-vowel AEIOU + emotion) & Cheeks
  mouthOpenY: number; // 0 .. 1
  mouthForm: number; // -1 (frown) .. +1 (smile)
  mouthFunnel: number; // 0 .. 1 (O shape)
  mouthPucker: number; // 0 .. 1 (U shape)
  mouthX: number; // -1 .. 1 (asymmetric shift)
  cheekPuff: number; // 0 .. 1
  cheekBlush: number; // 0 .. 1

  // Physics controls
  physicsStrength: number; // 0 .. 2
  hairStiffness: number; // 0.4 .. 1.8
  airDamping: number; // 0.4 .. 1.5
  eyeJellyStrength: number; // 0 .. 2
  wind: number; // 0 .. 2
}

export interface PhysicsOutputs {
  hairFront: number;
  hairSide1: number;
  hairSide2: number;
  hairBack1: number;
  hairBack2: number;
  twinTailL1: number;
  twinTailL2: number;
  twinTailR1: number;
  twinTailR2: number;
  ahoge: number;
  accessory: number;
  eyeJellyX: number;
  eyeJellyY: number;
  lashWiggle: number;
  bustOffsetX: number;
  bustOffsetY: number;
  armL: number;
  armR: number;
  bounceOffsetY: number;
  bounceVelY: number;
  windPhase: number;
}

export type TrackingMode = 'cursor' | 'demo' | 'webcam' | 'manual';
export type StageBackground = 'studio' | 'dark' | 'transparent' | 'chroma';
export type ExpressionId =
  | 'normal'
  | 'happy'
  | 'troubled'
  | 'tsun'
  | 'wink'
  | 'surprised'
  | 'shy_puff'
  | 'sleepy'
  | 'smirk';
export type VowelId = 'closed' | 'A' | 'I' | 'U' | 'E' | 'O';
export type MotionId = 'nod' | 'tilt' | 'talk' | 'breeze' | 'bounce';
export type BlinkRate = 'calm' | 'normal' | 'lively';

export interface ViewerSettings {
  trackingMode: TrackingMode;
  autoBlink: boolean;
  blinkRate: BlinkRate;
  autoBreath: boolean;
  physicsEnabled: boolean;
  glueEnabled: boolean;
  clippingMasksEnabled: boolean;
  dynamicDrawOrder: boolean;
  bangsShadow: boolean;
  eyeThroughBangs: boolean;
  showMesh: boolean;
  showDeformers: boolean;
  explodedView: boolean;
  soloPartId: string | null;
  editLandmarks: boolean;
  background: StageBackground;
  darkUi: boolean;
}

export interface MocapSettings {
  mirror: boolean;
  privacyMode: boolean;
  showLandmarks: boolean;
  audioLipSync: boolean;
  smoothing: number; // 0 .. 1
  headGain: number; // 0.4 .. 2.0
  expressionGain: number; // 0.4 .. 2.0
}

export interface MocapTelemetry {
  active: boolean;
  loading: boolean;
  fps: number;
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  audioLevel: number;
  error?: string;
}

export interface DecomposeProgressEvent {
  step: number;
  totalSteps: number;
  stage: string;
  message: string;
  part?: RigPart;
  landmarks?: AvatarLandmarks;
  error?: string;
  done?: boolean;
}

export interface HistoryRecordMeta {
  id: string;
  name: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  partCount: number;
  createdWith: AvatarModel['createdWith'];
  createdAt: number;
  updatedAt: number;
  modelNote?: string;
  sizeBytes: number;
  sourceType: 'created' | 'imported' | 'preset';
}
