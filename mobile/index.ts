import { registerRootComponent } from 'expo';
// Imported for its side effect: the push task must be defined in the headless JS context too.
import './src/push';
import App from './App';

registerRootComponent(App);
