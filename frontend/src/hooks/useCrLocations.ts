import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type {
  CrCantonItem,
  CrDistrictItem,
  CrLocationsTree,
  CrProvinceItem,
} from '../api/types';

export interface ParsedCrAddress {
  provinceCode: string;
  provinceName: string;
  cantonCode: string;
  cantonName: string;
  districtCode: string;
  districtName: string;
  otrasSenas: string;
  formattedAddress: string;
}

const EMPTY_TREE: CrLocationsTree = {
  provinces: [],
  cantons: [],
  districts: [],
};

let cachedTree: CrLocationsTree | null = null;
let inflightTree: Promise<CrLocationsTree> | null = null;

export function normalizeCrText(value: string | undefined | null): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function formatCrAddress(
  provinceName?: string,
  cantonName?: string,
  districtName?: string,
  otrasSenas?: string,
): string {
  const parts = [provinceName, cantonName, districtName]
    .map((x) => String(x ?? '').trim())
    .filter(Boolean);
  const senas = String(otrasSenas ?? '').trim();
  if (senas) {
    const existing = new Set(parts.map((p) => normalizeCrText(p)));
    if (!existing.has(normalizeCrText(senas))) {
      parts.push(senas);
    }
  }
  return parts.join(', ');
}

function findProvinceInTree(
  tree: CrLocationsTree,
  token: string | number | undefined | null,
): CrProvinceItem | undefined {
  const clean = String(token ?? '').trim();
  if (!clean) return undefined;
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    return tree.provinces.find((p) => p.id === n || p.code === String(n));
  }
  const norm = normalizeCrText(clean);
  return tree.provinces.find((p) => normalizeCrText(p.name) === norm);
}

function findCantonInTree(
  tree: CrLocationsTree,
  province: CrProvinceItem | undefined,
  token: string | number | undefined | null,
): CrCantonItem | undefined {
  if (!province) return undefined;
  const clean = String(token ?? '').trim();
  if (!clean) return undefined;
  const list = tree.cantons.filter((c) => c.province_id === province.id);
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    if (n >= 100) {
      const byId = list.find((c) => c.id === n);
      if (byId) return byId;
    }
    const code = String(n).padStart(2, '0');
    return list.find((c) => c.code === code);
  }
  const norm = normalizeCrText(clean);
  return list.find((c) => normalizeCrText(c.name) === norm);
}

function findDistrictInTree(
  tree: CrLocationsTree,
  canton: CrCantonItem | undefined,
  token: string | number | undefined | null,
): CrDistrictItem | undefined {
  if (!canton) return undefined;
  const clean = String(token ?? '').trim();
  if (!clean) return undefined;
  const list = tree.districts.filter((d) => d.canton_id === canton.id);
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    if (n >= 10000) {
      const byId = list.find((d) => d.id === n);
      if (byId) return byId;
    }
    const code = String(n).padStart(2, '0');
    return list.find((d) => d.code === code);
  }
  const norm = normalizeCrText(clean);
  return list.find((d) => normalizeCrText(d.name) === norm);
}

function cleanOtrasSenas(
  otrasSenas: string,
  provinceName: string,
  cantonName: string,
  districtName: string,
): string {
  const clean = otrasSenas.trim();
  if (!clean) return '';
  const dup = new Set(
    [provinceName, cantonName, districtName]
      .filter(Boolean)
      .map((x) => normalizeCrText(x)),
  );
  return dup.has(normalizeCrText(clean)) ? '' : clean;
}

export function parseCrAddressWithTree(
  rawAddress: string | undefined | null,
  tree: CrLocationsTree,
  explicit?: {
    province?: string;
    canton?: string;
    district?: string;
    otrasSenas?: string;
  },
): ParsedCrAddress {
  let prov: CrProvinceItem | undefined;
  let cant: CrCantonItem | undefined;
  let dist: CrDistrictItem | undefined;
  let senas = String(explicit?.otrasSenas ?? '').trim();

  if (explicit?.province) {
    prov = findProvinceInTree(tree, explicit.province);
    if (prov && explicit.canton) {
      cant = findCantonInTree(tree, prov, explicit.canton);
      if (cant && explicit.district) {
        dist = findDistrictInTree(tree, cant, explicit.district);
      }
    }
  }

  const rawClean = String(rawAddress ?? '').trim();
  const tokens = rawClean ? rawClean.split(',').map((t) => t.trim()).filter(Boolean) : [];

  // Patrón crudo de FacturacionOrba: "[otras_senas], DD, CC, P" (ej. "Cartago, 02, 08, 3")
  if (!prov && tokens.length >= 3) {
    const lastD = tokens[tokens.length - 3];
    const lastC = tokens[tokens.length - 2];
    const lastP = tokens[tokens.length - 1];
    if (
      /^\d+$/.test(lastP) &&
      Number(lastP) >= 1 &&
      Number(lastP) <= 7 &&
      /^\d{1,2}$/.test(lastC) &&
      /^\d{1,2}$/.test(lastD)
    ) {
      const pCand = findProvinceInTree(tree, lastP);
      if (pCand) {
        prov = pCand;
        cant = findCantonInTree(tree, pCand, lastC);
        dist = findDistrictInTree(tree, cant, lastD);
        if (!senas) {
          senas = tokens.slice(0, -3).join(', ').trim();
        }
      }
    }
  }

  // Formato legible: "Provincia, Cantón, Distrito[, Otras señas]"
  if (!prov && tokens.length >= 1) {
    const pCand = findProvinceInTree(tree, tokens[0]);
    if (pCand) {
      prov = pCand;
      let consumed = 1;
      if (tokens.length >= 2) {
        const cCand = findCantonInTree(tree, pCand, tokens[1]);
        if (cCand) {
          cant = cCand;
          consumed = 2;
          if (tokens.length >= 3) {
            const dCand = findDistrictInTree(tree, cCand, tokens[2]);
            if (dCand) {
              dist = dCand;
              consumed = 3;
            }
          }
        }
      }
      if (!senas && tokens.length > consumed) {
        senas = tokens.slice(consumed).join(', ').trim();
      }
    }
  }

  if (!prov && !senas && rawClean) {
    senas = rawClean;
  }

  const pName = prov?.name ?? '';
  const cName = cant?.name ?? '';
  const dName = dist?.name ?? '';
  if (prov) {
    senas = cleanOtrasSenas(senas, pName, cName, dName);
  }

  return {
    provinceCode: prov?.code ?? '',
    provinceName: pName,
    cantonCode: cant?.code ?? '',
    cantonName: cName,
    districtCode: dist?.code ?? '',
    districtName: dName,
    otrasSenas: senas,
    formattedAddress: prov
      ? formatCrAddress(pName, cName, dName, senas)
      : senas,
  };
}

async function fetchCrTreeOnce(): Promise<CrLocationsTree> {
  if (cachedTree) return cachedTree;
  if (!inflightTree) {
    inflightTree = api
      .getCrLocationsTree()
      .then((res) => {
        if (res.ok && res.data) {
          cachedTree = res.data;
          return res.data;
        }
        return EMPTY_TREE;
      })
      .catch(() => EMPTY_TREE)
      .finally(() => {
        inflightTree = null;
      });
  }
  return inflightTree;
}

export function useCrLocations(enabled = true) {
  const [tree, setTree] = useState<CrLocationsTree>(() => cachedTree ?? EMPTY_TREE);
  const [loading, setLoading] = useState<boolean>(enabled && !cachedTree);

  useEffect(() => {
    if (!enabled) return;
    if (cachedTree) {
      setTree(cachedTree);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void fetchCrTreeOnce().then((loaded) => {
      if (!active) return;
      setTree(loaded);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [enabled]);

  const findProvince = useCallback(
    (token: string | number | undefined | null) => findProvinceInTree(tree, token),
    [tree],
  );

  const findCanton = useCallback(
    (
      provinceToken: string | number | undefined | null,
      cantonToken: string | number | undefined | null,
    ) => findCantonInTree(tree, findProvinceInTree(tree, provinceToken), cantonToken),
    [tree],
  );

  const findDistrict = useCallback(
    (
      provinceToken: string | number | undefined | null,
      cantonToken: string | number | undefined | null,
      districtToken: string | number | undefined | null,
    ) => {
      const p = findProvinceInTree(tree, provinceToken);
      const c = findCantonInTree(tree, p, cantonToken);
      return findDistrictInTree(tree, c, districtToken);
    },
    [tree],
  );

  const getCantons = useCallback(
    (provinceToken: string | number | undefined | null): CrCantonItem[] => {
      const p = findProvinceInTree(tree, provinceToken);
      if (!p) return [];
      return tree.cantons.filter((c) => c.province_id === p.id);
    },
    [tree],
  );

  const getDistricts = useCallback(
    (
      cantonToken: string | number | undefined | null,
      provinceToken?: string | number | undefined | null,
    ): CrDistrictItem[] => {
      const clean = String(cantonToken ?? '').trim();
      if (!clean) return [];
      if (provinceToken) {
        const p = findProvinceInTree(tree, provinceToken);
        const c = findCantonInTree(tree, p, clean);
        return c ? tree.districts.filter((d) => d.canton_id === c.id) : [];
      }
      if (/^\d+$/.test(clean) && Number(clean) >= 100) {
        return tree.districts.filter((d) => d.canton_id === Number(clean));
      }
      return [];
    },
    [tree],
  );

  const parseCrAddressText = useCallback(
    (
      rawAddress: string | undefined | null,
      explicit?: {
        province?: string;
        canton?: string;
        district?: string;
        otrasSenas?: string;
      },
    ) => parseCrAddressWithTree(rawAddress, tree, explicit),
    [tree],
  );

  return {
    tree,
    provinces: tree.provinces,
    loading,
    findProvince,
    findCanton,
    findDistrict,
    getCantons,
    getDistricts,
    formatCrAddress,
    parseCrAddressText,
  };
}
