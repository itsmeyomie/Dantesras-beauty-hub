import { Component, inject } from '@angular/core';
import { IonIcon } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { giftOutline } from 'ionicons/icons';
import { PortalService } from './portal.service';

/** Banner for the open school offers (e.g. the January intake). Shows nothing when no offer is open. */
@Component({
  selector: 'app-offer-banner',
  imports: [IonIcon],
  template: `
    @if (p.offers().length) {
      <div class="p-offer" data-testid="offer-banner">
        <ion-icon name="gift-outline"></ion-icon>
        <div class="k">{{ p.offers()[0].name }} offer</div>
        <div class="t">
          @for (o of p.offers(); track o.id) { <div>{{ o.course }} {{ pct(o.pct) }}% off</div> }
        </div>
        <div class="d">Book and pay the booking fee by {{ until() }}. Start in {{ month() }}. The discount is on the whole course fee.</div>
      </div>
    }
  `,
})
export class OfferBannerComponent {
  readonly p = inject(PortalService);
  constructor() {
    addIcons({ giftOutline });
  }
  pct(n: number) {
    return Number(n);
  }
  /** the last day to book and pay (the offer closes at the very start of the next day) */
  until() {
    const o = this.p.offers()[0];
    return new Date(new Date(o.book_until).getTime() - 60_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Africa/Nairobi' });
  }
  month() {
    return new Date(this.p.offers()[0].start_from + 'T12:00:00').toLocaleDateString('en-GB', { month: 'long' });
  }
}
