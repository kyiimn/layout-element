export type CompositionState = {
  composing: boolean;
  startOffset: number;
  data: string;
};

export const beginComposition = (startOffset: number): CompositionState => ({
  composing: true,
  startOffset,
  data: "",
});

export const updateComposition = (state: CompositionState, data: string): CompositionState => ({
  ...state,
  data,
});

export const endComposition = (state: CompositionState): CompositionState => ({
  ...state,
  composing: false,
});
