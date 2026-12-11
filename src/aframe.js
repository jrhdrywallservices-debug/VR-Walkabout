import 'aframe';

// A-Frame 1.8 sets up <a-scene> before it has registered its own components
// when it loads after the page is parsed, so the scene's permission component
// is missing when the camera's look-controls read it on phones, and the scene
// never loads. Setting it again now that it is registered creates it in time.
document.querySelector('a-scene').setAttribute('device-orientation-permission-ui', '');
