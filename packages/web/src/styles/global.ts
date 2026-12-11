// The app's global stylesheets, in cascade order. HeroUI v3 comes first so
// that index.css (HeroUI v2 and the app) wins where both builds emit the same
// Tailwind theme variable. See heroui-v3.css for why they are separate builds.
import './heroui-v3.css';
import '../index.css';
