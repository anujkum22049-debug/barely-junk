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

interface NominatimAddress {
  house_number?: string;
  building?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  residential?: string;
  quarter?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  county?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
}

function cleanPincode(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 6) {
    return digits.slice(0, 6);
  }
  return '';
}

async function reverseGeocodeNominatim(
  lat: number,
  lng: number
): Promise<DetectedLocation | null> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&addressdetails=1`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      display_name?: string;
      address?: NominatimAddress;
    };
    const addr = data.address;
    if (!addr) return null;

    const houseBuilding = [addr.house_number, addr.building]
      .filter(Boolean)
      .join(', ');

    const streetParts = [
      addr.road,
      addr.neighbourhood || addr.residential || addr.quarter,
      addr.suburb,
    ].filter(Boolean);
    const streetArea =
      streetParts.join(', ') || addr.city_district || '';

    const city =
      addr.city ||
      addr.town ||
      addr.village ||
      addr.state_district ||
      addr.county ||
      '';
    const state = addr.state || '';
    const pincode = cleanPincode(addr.postcode);
    const fullAddress =
      [houseBuilding, streetArea, city, state, pincode]
        .filter(Boolean)
        .join(', ') ||
      data.display_name ||
      `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

    return {
      houseBuilding,
      streetArea,
      city,
      state,
      pincode,
      fullAddress,
      lat,
      lng,
    };
  } catch {
    return null;
  }
}

async function reverseGeocodeBigDataCloud(
  lat: number,
  lng: number
): Promise<DetectedLocation | null> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      locality?: string;
      city?: string;
      principalSubdivision?: string;
      postcode?: string;
    };

    const city = data.city || data.locality || '';
    const streetArea =
      data.locality && data.locality !== city ? data.locality : '';
    const state = data.principalSubdivision || '';
    const pincode = cleanPincode(data.postcode);
    const fullAddress = [streetArea, city, state, pincode]
      .filter(Boolean)
      .join(', ');

    return {
      houseBuilding: '',
      streetArea,
      city,
      state,
      pincode,
      fullAddress: fullAddress || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      lat,
      lng,
    };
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

        const fromNominatim = await reverseGeocodeNominatim(lat, lng);
        if (fromNominatim) {
          resolve(fromNominatim);
          return;
        }

        const fromBigData = await reverseGeocodeBigDataCloud(lat, lng);
        if (fromBigData) {
          resolve(fromBigData);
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
