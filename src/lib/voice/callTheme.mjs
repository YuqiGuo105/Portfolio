// The ground Mr. Pot stands on during a call, in each theme. The 3D scene paints it, and the call
// window continues the same colour below the stage (--vc-floor in LiveVoiceCall.module.css), so
// the two must stay equal: tests/voice-call-theme.test.mjs compares them.
export const CALL_GROUND = {
  light: { floor: '#f4efe7', shadow: '#5d5348', shade: 0.13 },
  dark: { floor: '#1c2025', shadow: '#000000', shade: 0.36 },
};

// The loop on Mr. Pot's lid is a line of ink with nothing behind it but the wall. On the paper
// wall that reads; on the night wall ink on near-black disappears, so at night the loop is drawn
// in the white of his eyes, the strongest contrast he has against that wall, and as a solid knob
// with its opening filled in. Everything else on
// him sits on his silver body and stays as it is. The still picture shown before the 3D scene is
// ready gets the same loop from public/assets/images/mr-pot-lid-loop-night.png, laid over it.
export const CALL_LID_LOOP = { light: '#30312f', dark: '#30312f', fill: '#c2c2bf' };

// The site switches themes with a class on <body> (src/layout/Header.js); the chat window also
// honours a `dark` class on the page, so the call does too.
export const isDarkPage = (doc = globalThis.document) =>
  Boolean(doc?.body?.classList.contains('dark-skin') || doc?.querySelector?.('html.dark, body.dark'));
