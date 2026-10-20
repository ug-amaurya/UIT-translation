import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { inject } from '@vercel/analytics';

inject();

bootstrapApplication(App, appConfig).catch((err) => {
  // Silent error handling - bootstrap errors are suppressed
});
