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

export const cancelComposition = (state: CompositionState): CompositionState => ({
  composing: false,
  startOffset: state.startOffset,
  data: "",
});
