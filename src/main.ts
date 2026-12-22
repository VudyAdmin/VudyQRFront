console.log('[VUDY] Angular bootstrap - zoneless');

import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { AppComponent } from './app/app.component';

bootstrapApplication(AppComponent, {
  providers: [
    provideHttpClient(),
    provideZonelessChangeDetection()
  ]
}).catch(error => {
  console.error('[VUDY] Angular bootstrap error:', error);
});
