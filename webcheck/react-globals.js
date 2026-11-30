// Browser globals for the card harness: the plugin bundle expects its host to
// provide `react` and `react/jsx-runtime`, and the harness needs a DOM renderer.
import * as React from "./react/index.js";
import * as ReactJSXRuntime from "./react/jsx-runtime.js";
import * as ReactDOMClient from "./react-dom/client.js";

window.React = React;
window.ReactJSXRuntime = ReactJSXRuntime;
window.ReactDOMClient = ReactDOMClient;
