import { createBrowserRouter } from 'react-router';
import { ConsoleRoute, LandingRoute } from './RouteStates';

export const router = createBrowserRouter([
  { path: '/', element: <LandingRoute /> },
  { path: '/console', element: <ConsoleRoute /> },
  { path: '*', element: <LandingRoute /> },
]);
