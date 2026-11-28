import { apiRequest } from '../services/apiClient';

export interface DetectedLocation {
  houseBuilding: string;
  streetArea: string;
  city: string;
  state: string;
  pincode: string;
  fullAddress: string;
  lat: number;
  lng: number;
}

async function reverseGeocodeViaBackend(
  lat: number,
  lng: number
): Promise<DetectedLocation | null> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
    });
    const res = await apiRequest<{ location?: DetectedLocation }>(
      `/api/geocode/reverse?${params.toString()}`,
      {
        method: 'GET',
        skipAuthHeader: true,
      }
    );
    return res.location ?? null;
  } catch {
    return null;
  }
}

export function detectBrowserLiveLocation(): Promise<DetectedLocation> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Live geolocation is not supported in this browser.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude: lat, longitude: lng } = position.coords;

        const location = await reverseGeocodeViaBackend(lat, lng);
        if (location) {
          resolve(location);
          return;
        }

        reject(
          new Error(
            'Detected GPS coordinates, but address lookup was unavailable. Please enter your address manually.'
          )
        );
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(
            new Error(
              'Location permission denied. Please allow location access or add your address manually.'
            )
          );
          return;
        }
        if (err.code === err.TIMEOUT) {
          reject(
            new Error(
              'Location request timed out. Please try again or add your address manually.'
            )
          );
          return;
        }
        reject(
          new Error(
            'Unable to fetch your current location. Please add your address manually.'
          )
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000,
      }
    );
  });
}
