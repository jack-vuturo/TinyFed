// Black on white, with one red. Red marks what matters right now: a fall, the
// question about one, and progress. Nothing decorative is red.
export const c = {
  white: '#FFFFFF',
  black: '#000000',
  fog: '#F3F3F3',
  line: '#E2E2E2',
  mute: '#6B6B6B',
  red: '#E11D2E',
  redSoft: '#FDECEE',
};

// Poppins: circles and straight strokes, the same geometry as the symbols.
// Weight comes from the family name, so styles never set fontWeight.
export const font = {
  regular: 'Poppins_400Regular',
  medium: 'Poppins_500Medium',
  bold: 'Poppins_600SemiBold',
};

// Raw signal colours for the detailed trace: black is acceleration, red is rotation.
export const accelColors = ['#000000', '#6B6B6B', '#A6A6A6'];
export const gyroColors = ['#E11D2E', '#F0808A', '#8C0F1A'];
