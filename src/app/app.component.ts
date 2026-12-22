import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpClientModule } from '@angular/common/http';
import { BrowserQRCodeReader, IScannerControls } from '@zxing/browser';

/** Pantallas disponibles durante el flujo de lectura y pago. */
type Screen = 'scanner' | 'amount';

/** Información del comercio extraída del código QR. */
interface QrData {
  merchant: string;
  wallet: string;
}

/** Componente principal: lectura QR, captura del importe y apertura del pago. */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, HttpClientModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css'
})
export class AppComponent implements AfterViewInit, OnDestroy {
  @ViewChild('video') video?: ElementRef<HTMLVideoElement>;
  @ViewChild('paymentFrame') paymentFrame?: ElementRef<HTMLIFrameElement>;

  // Estado reactivo de la interfaz y de la solicitud de pago.
  readonly screen = signal<Screen>('scanner');
  readonly wallet = signal('');
  readonly merchant = signal('');
  readonly amountText = signal('0');
  readonly currency = signal('USD');
  readonly loading = signal(false);
  readonly error = signal('');
  readonly modal = signal(false);
  readonly requestId = signal('');
  readonly paymentUrl = signal('');

  readonly keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];

  // Lector de códigos QR y controles de la sesión de cámara.
  private readonly reader = new BrowserQRCodeReader();
  private controls?: IScannerControls;

  constructor(private readonly http: HttpClient) {}

  /**
   * Inicia el lector de QR cuando Angular ha inicializado la vista y el elemento de video.
   */
  ngAfterViewInit(): void {
    void this.startCamera();
  }

  /**
   * Libera la cámara al destruir el componente para evitar recursos activos.
   */
  ngOnDestroy(): void {
    this.stopCamera();
  }

  /**
   * Solicita acceso a la cámara, decodifica códigos QR y cambia a la pantalla de importe cuando obtiene datos válidos.
   */
  async startCamera(): Promise<void> {
    this.error.set('');
    this.stopCamera();

    const video = this.video?.nativeElement;
    if (!video) {
      return;
    }

    try {
      this.controls = await this.reader.decodeFromVideoDevice(
        undefined,
        video,
        (result, _error, controls) => {
          if (!result) {
            return;
          }

          const data = this.extractQrData(result.getText());

          if (!data) {
            this.error.set('El QR no contiene un comercio y una wallet EVM válidos.');
            return;
          }

          this.merchant.set(data.merchant);
          this.wallet.set(data.wallet);
          controls.stop();
          this.controls = undefined;
          this.screen.set('amount');
        }
      );
    } catch (error) {
      console.error('[QR] Camera error:', error);
      this.error.set(
        'No fue posible abrir la cámara. Verificá el permiso de cámara y que la página esté usando HTTPS.'
      );
    }
  }

  /**
   * Detiene el lector y libera las pistas de video del dispositivo.
   */
  stopCamera(): void {
    this.controls?.stop();
    this.controls = undefined;

    const video = this.video?.nativeElement;
    const stream = video?.srcObject as MediaStream | null;

    stream?.getTracks().forEach(track => track.stop());

    if (video) {
      video.srcObject = null;
    }
  }

  /**
   * Restablece el estado del pago y vuelve a activar el escáner.
   */
  scanAgain(): void {
    this.closeModal();

    this.stopCamera();
    this.requestId.set('');
    this.wallet.set('');
    this.merchant.set('');
    this.amountText.set('0');
    this.error.set('');
    this.screen.set('scanner');

    setTimeout(() => {
      void this.startCamera();
    }, 100);
  }

  /**
   * Procesa las teclas del importe y limita la entrada a dos decimales.
   * @param key Tecla seleccionada en el teclado numérico.
   */
  press(key: string): void {
    let value = this.amountText();

    if (key === 'back') {
      this.amountText.set(value.length > 1 ? value.slice(0, -1) : '0');
      return;
    }

    if (key === '.') {
      if (value.includes('.')) {
        return;
      }
      this.amountText.set(`${value}.`);
      return;
    }

    const decimals = value.split('.')[1];
    if (decimals && decimals.length >= 2) {
      return;
    }

    this.amountText.set(value === '0' ? key : `${value}${key}`);
  }

  /**
   * Convierte el importe ingresado a un número; devuelve cero si no es válido.
   * @returns Importe numérico.
   */
  amount(): number {
    return Number(this.amountText()) || 0;
  }

  /**
   * Devuelve el importe con dos decimales para mostrarlo en pantalla.
   * @returns Importe formateado a dos decimales.
   */
  formattedAmount(): string {
    return this.amount().toFixed(2);
  }

  /**
   * Comprueba que el importe sea positivo y la dirección EVM tenga un formato válido.
   * @returns true cuando se puede crear el pago.
   */
  canPay(): boolean {
    return this.amount() > 0 && /^0x[a-fA-F0-9]{40}$/.test(this.wallet());
  }

  /**
   * Crea una solicitud de pago mediante el backend y muestra la URL de Vudy en un iframe.
   */
  pay(): void {
    if (!this.canPay() || this.loading()) {
      return;
    }

    this.loading.set(true);
    this.error.set('');

    this.http.post<any>('/api/vudy/request', {
      amount: this.amount(),
      currency: this.currency(),
      targetAddress: this.wallet(),
      note: this.merchant() ? `Pago a ${this.merchant()}` : 'QR Mobile Payment'
    }).subscribe({
      next: response => {
        this.loading.set(false);

        const data = response?.data;

        if (!response?.success || !data?.url) {
          this.error.set(response?.error?.message || 'Vudy no devolvió la URL de pago.');
          return;
        }

        this.requestId.set(data.id || '');
        this.paymentUrl.set(data.url);
        this.modal.set(true);
        document.body.classList.add('modal-open');

        // La URL se asigna una sola vez al iframe para evitar recargas del checkout.
        setTimeout(() => {
          const frame = this.paymentFrame?.nativeElement;

          if (!frame) {
            this.error.set('No se pudo abrir la página de pago.');
            return;
          }

          console.log('[VUDY] Loading iframe ONCE:', data.url);
          frame.src = data.url;
        }, 0);
      },
      error: error => {
        this.loading.set(false);
        console.error('[VUDY] Create request error:', error);
        this.error.set(
          error?.error?.error?.message ||
          error?.error?.message ||
          'No fue posible crear el pago.'
        );
      }
    });
  }

  /**
   * Cierra el modal, limpia la URL de pago y restaura el desplazamiento del documento.
   */
  closeModal(): void {
    const frame = this.paymentFrame?.nativeElement;

    if (frame) {
      frame.src = 'about:blank';
    }

    this.modal.set(false);
    this.paymentUrl.set('');
    document.body.classList.remove('modal-open');
  }

  /**
   * Interpreta QR en formato URL, JSON, wallet EVM o URI ethereum; devuelve null si no es válido.
   * @param raw Contenido textual leído desde el código QR.
   * @returns Comercio y wallet, o null si el QR no es reconocido.
   */
  extractQrData(raw: string): QrData | null {
    const value = raw.trim();

    // Formato de URL recomendado:
    // https://pay.vudy.local/qr?merchant=Dulce+Deseo&wallet=0x...
    try {
      const url = new URL(value);
      const wallet =
        url.searchParams.get('wallet') ||
        url.searchParams.get('address') ||
        url.searchParams.get('targetAddress') ||
        '';

      const merchant =
        url.searchParams.get('merchant') ||
        url.searchParams.get('business') ||
        url.searchParams.get('name') ||
        'Comercio';

      if (/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
        return { merchant, wallet };
      }
    } catch {
      // Si no es una URL válida, se prueban los demás formatos admitidos.
    }

    // Compatibilidad con códigos QR que contienen un objeto JSON.
    try {
      const data = JSON.parse(value);
      const wallet = String(
        data.wallet || data.address || data.targetAddress || ''
      );
      const merchant = String(
        data.merchant || data.business || data.name || 'Comercio'
      );

      if (/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
        return { merchant, wallet };
      }
    } catch {
      // El contenido no es JSON; continuar con los demás formatos.
    }

    // Compatibilidad con códigos QR que contienen únicamente una wallet EVM.
    if (/^0x[a-fA-F0-9]{40}$/.test(value)) {
      return { merchant: 'Comercio', wallet: value };
    }

    // Compatibilidad con el esquema URI ethereum:0x...
    const ethereum = value.match(/^ethereum:(0x[a-fA-F0-9]{40})/);
    if (ethereum?.[1]) {
      return { merchant: 'Comercio', wallet: ethereum[1] };
    }

    return null;
  }
}
