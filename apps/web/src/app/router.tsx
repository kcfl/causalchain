import { createBrowserRouter } from 'react-router';
import { ConsoleRoute, LandingRoute, TrackingRoute } from './RouteStates';

export const router = createBrowserRouter([
  { path: '/', element: <LandingRoute /> },
  { path: '/track', element: <TrackingRoute /> },
  { path: '/track/:trackingId', element: <TrackingRoute /> },
  { path: '/console', element: <ConsoleRoute /> },
  { path: '*', element: <LandingRoute /> },
]);
