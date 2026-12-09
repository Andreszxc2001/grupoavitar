import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import worker from "../worker.mjs";
import cleanupWorker from "../cleanup/index.mjs";
import {
  activeVacancies,
  getActiveVacancies,
  isPublicSupabaseKey,
  isServiceRoleKey,
  isVacancy,
  parseJsonObject,
  resolveImageUrl,
  slugify,
  vacancyJsonFromSources,
} from "../worker.mjs";

const SUPABASE_URL = "https://example.supabase.co";
const NOW = new Date("2026-11-15T12:00:00.000Z");
const ANON_KEY = `header.${Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url")}.signature`;
const SERVICE_KEY = `header.${Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url")}.signature`;

function jsonLdFromHtml(html, type) {
  const scripts = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
  for (const script of scripts) {
    const raw = script.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
    const data = JSON.parse(raw);
    if (data["@type"] === type) return data;
  }
  return null;
}

function publication(overrides = {}) {
  return {
    id: "12345678-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-11-14T12:00:00.000Z",
    tipo: "json",
    estado: "Procesada",
    texto_ocr: "OCR_ONLY_TEXT_DO_NOT_RENDER",
    texto_ia: {
      cargo: "Panadero artesanal",
      titulo: "Panadero artesanal",
      empresa: "Vaz Perfumes",
      salario: "$1.500.000",
      contacto: {
        link: "No disponible",
        correo: "No disponible",
        telefono: "No disponible",
      },
      ubicacion: "Santa Marta",
      requisitos: ["Experiencia previa"],
      descripcion: "Panadero artesanal con experiencia en Santa Marta.",
      tipo_contrato: "Tiempo completo",
    },
    imagen_url: "post/foto.jpg",
    canal_nombre: "Empleos",
    canal_url: "https://example.com/canal",
    metadata: {},
    ...overrides,
  };
}

const VAZ_PERFUMES_JSON = `{
  "cargo": "No disponible",
  "titulo": "No disponible",
  "empresa": "Vaz Perfumes",
  "salario": "No disponible",
  "contacto": {
    "link": "No disponible",
    "correo": "No disponible",
    "telefono": "No disponible"
  },
  "ubicacion": "No disponible",
  "requisitos": [
    "No disponible"
  ],
  "descripcion": "Solicita nuestro catálogo de marcas de belleza, perfumes y productos originales como agua de perfume, cremas hidratantes y fragancias como Vanila, Victorias Secret y otras marcas de calidad. Enfocados en belleza, aroma y calidad que se siente.",
  "tipo_contrato": "No disponible"
}`;

function jsonPublication(overrides = {}) {
  return publication({
    id: "11111111-1234-1234-1234-123456789abc",
    tipo: "json",
    texto_ocr: "",
    texto_ia: VAZ_PERFUMES_JSON,
    imagen_url: "post/catalogo.jpg",
    canal_nombre: "Catálogos",
    ...overrides,
  });
}

function completeJsonPublication() {
  return jsonPublication({
    id: "22222222-1234-1234-1234-123456789abc",
    texto_ia: JSON.stringify({
      cargo: "Asesor de ventas",
      titulo: "Asesor de ventas",
      empresa: "Vaz Perfumes",
      salario: "$1.200.000",
      contacto: {
        link: "https://wa.me/573019441676",
        correo: "empleos@example.com",
        telefono: "300 944 1676",
      },
      ubicacion: "Cali",
      requisitos: ["Experiencia en ventas", "Disponibilidad inmediata"],
      descripcion: "Atención a clientes y venta de perfumes y productos de belleza.",
      tipo_contrato: "Tiempo completo",
    }),
  });
}

test("only publishes posts that include vacancy JSON", () => {
  assert.equal(isVacancy(publication()), true);
  assert.equal(isVacancy(jsonPublication()), true);
  assert.equal(
    isVacancy(
      publication({
        texto_ocr: "",
        texto_ia: "**Buscamos Auxiliar Operativo en Cartagena**\nRequisitos: experiencia previa.",
      }),
    ),
    false,
  );
  assert.equal(
    isVacancy(publication({ texto_ia: null, texto_ocr: "Busco empleo como panadero." })),
    false,
  );
  assert.equal(
    isVacancy(publication({ texto_ia: "", texto_ocr: "Promoción de panadería artesanal." })),
    false,
  );
  assert.deepEqual(
    activeVacancies(
      [publication({ texto_ia: "Vacante: Panadero artesanal", texto_ocr: "" })],
      SUPABASE_URL,
      NOW,
    ),
    [],
  );
});

test("reads vacancy fields from JSON data", () => {
  const [vacancy] = activeVacancies([publication()], SUPABASE_URL, NOW);
  assert.equal(vacancy.title, "Panadero artesanal");
  assert.equal(vacancy.company, "Vaz Perfumes");
  assert.equal(vacancy.location, "Santa Marta");
  assert.equal(vacancy.salary, "$1.500.000");
});

test("acepta imágenes https de cualquier host y conserva las rutas relativas", () => {
  const bucket = "https://example.supabase.co/storage/v1/object/public/imagenes_posts/";
  const r2 = "https://pub-ejemplo.r2.dev/Vacantes/grupo/foto%20original.webp";
  assert.equal(resolveImageUrl(r2, SUPABASE_URL), r2);
  assert.equal(
    resolveImageUrl("post/foto original.jpg", SUPABASE_URL),
    `${bucket}post/foto%20original.jpg`,
  );
  assert.equal(resolveImageUrl("imagenes_posts/post/foto.jpg", SUPABASE_URL), `${bucket}post/foto.jpg`);
  assert.equal(resolveImageUrl(`${bucket}post/foto.jpg`, SUPABASE_URL), `${bucket}post/foto.jpg`);
  assert.equal(resolveImageUrl("/storage/v1/object/public/imagenes_posts/post/foto.jpg", SUPABASE_URL), `${bucket}post/foto.jpg`);
  for (const invalid of [
    "http://example.supabase.co/post/foto.jpg",
    "data:image/png;base64,AAAA",
    "javascript:alert(1)",
    "post/../secreto.jpg",
    "post/%2e%2e/secreto.jpg",
    "/storage/v1/object/public/imagenes_posts/../secreto.jpg",
  ]) {
    assert.equal(resolveImageUrl(invalid, SUPABASE_URL), "", invalid);
  }
});

test("cabeceras de seguridad presentes en HTML, XML y texto", async () => {
  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  globalThis.fetch = async () => new Response(JSON.stringify([]), {
    headers: { "Content-Type": "application/json" },
  });
  const env = {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON_KEY,
    SITE_URL: "https://grupoavitar.com",
  };
  try {
    for (const path of ["/empleos", "/sitemap.xml", "/robots.txt"]) {
      const response = await worker.fetch(new Request(`https://grupoavitar.com${path}`), env);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get("content-security-policy"), /img-src 'self' data: https:/, path);
      assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/, path);
      assert.equal(response.headers.get("x-frame-options"), "DENY", path);
      assert.equal(response.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=(), payment=(), usb=()", path);
      assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin", path);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
      assert.equal(response.headers.get("strict-transport-security"), null, path);
    }
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("reads vacancy data from JSON posts and fills missing values with No disponible", () => {
  const post = jsonPublication();
  assert.equal(isVacancy(post), true);
  assert.deepEqual(parseJsonObject(post.texto_ia)?.empresa, "Vaz Perfumes");
  assert.equal(vacancyJsonFromSources(post.texto_ia)?.salario, "No disponible");

  const [vacancy] = activeVacancies([post], SUPABASE_URL, NOW);
  assert.equal(vacancy.slug, "vaz-perfumes-11111111");
  assert.equal(vacancy.title, "No disponible");
  assert.equal(vacancy.company, "Vaz Perfumes");
  assert.equal(vacancy.location, "No disponible");
  assert.equal(vacancy.salary, "No disponible");
  assert.equal(vacancy.contractType, "No disponible");
  assert.deepEqual(vacancy.requirements, ["No disponible"]);
  assert.equal(vacancy.contactLabel, "No disponible");
  assert.equal(vacancy.contactUrl, "");
  assert.match(vacancy.description, /catálogo de marcas de belleza/);

  const [complete] = activeVacancies([completeJsonPublication()], SUPABASE_URL, NOW);
  assert.equal(complete.slug, "asesor-de-ventas-cali-22222222");
  assert.equal(complete.salary, "$1.200.000");
  assert.equal(complete.contractType, "Tiempo completo");
  assert.deepEqual(complete.requirements, ["Experiencia en ventas", "Disponibilidad inmediata"]);
  assert.equal(complete.contactEmail, "empleos@example.com");
  assert.equal(complete.contactPhone, "300 944 1676");
  assert.match(complete.contactUrl, /^https:\/\/wa\.me\//);
});

test("slug omite No disponible y el detalle usa 301, 410 y 404", async () => {
  const base = publication();
  const sinUbicacion = publication({
    id: "abcdef12-1234-1234-1234-123456789abc",
    texto_ia: { ...base.texto_ia, ubicacion: "No disponible" },
  });
  const [vacancy] = activeVacancies([sinUbicacion], SUPABASE_URL, NOW);
  assert.equal(vacancy.slug, "panadero-artesanal-abcdef12");
  assert.doesNotMatch(vacancy.slug, /no-disponible/);

  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  globalThis.fetch = async () => new Response(JSON.stringify([sinUbicacion]), {
    headers: { "Content-Type": "application/json" },
  });
  const env = {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON_KEY,
    SITE_URL: "https://grupoavitar.com",
  };
  try {
    const anterior = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/panadero-artesanal-no-disponible-abcdef12"),
      env,
    );
    assert.equal(anterior.status, 301);
    assert.equal(anterior.headers.get("location"), "/empleos/panadero-artesanal-abcdef12");

    const canonico = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/panadero-artesanal-abcdef12"),
      env,
    );
    assert.equal(canonico.status, 200);

    const vencida = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/vacante-antigua-99999999"),
      env,
    );
    const vencidaHtml = await vencida.text();
    assert.equal(vencida.status, 410);
    assert.match(vencidaHtml, /^<!doctype html>\s*<html lang="es">/);
    assert.match(vencidaHtml, /<meta name="robots" content="noindex,follow">/);
    assert.match(vencidaHtml, /<a href="\/empleos">Ver ofertas vigentes<\/a>/);
    assert.match(vencida.headers.get("cache-control"), /^public, max-age=\d+$/);

    const invalida = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/vacante-sin-sufijo"),
      env,
    );
    const invalidaHtml = await invalida.text();
    assert.equal(invalida.status, 404);
    assert.match(invalidaHtml, /^<!doctype html>\s*<html lang="es">/);
    assert.match(invalidaHtml, /<meta name="robots" content="noindex,follow">/);
    assert.match(invalidaHtml, /<a href="\/empleos">Ver ofertas vigentes<\/a>/);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("deduplicates duplicate source text and preserves the database status", () => {
  const active = publication();
  const duplicate = publication({
    id: "87654321-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-11-14T13:00:00.000Z",
  });
  const expired = publication({
    id: "aaaaaaaa-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-10-26T11:59:59.999Z",
  });
  const future = publication({
    id: "bbbbbbbb-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-11-16T12:00:00.000Z",
  });
  const jobs = activeVacancies([active, duplicate, expired, future], SUPABASE_URL, NOW);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, future.id);
  assert.equal(jobs[0].status, "Procesada");
  assert.equal(jobs[0].location, "Santa Marta");
  assert.equal(jobs[0].salary, "$1.500.000");
});

test("keeps the database status and uses the placeholder when its image is missing", () => {
  const within = publication({
    id: "dddddddd-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-10-31T12:00:01.000Z",
  });
  const older = publication({
    id: "eeeeeeee-1234-1234-1234-123456789abc",
    fecha_publicacion: "2026-10-31T11:59:59.999Z",
    estado: "Vencida",
    imagen_url: null,
    texto_ia: {
      ...publication().texto_ia,
      titulo: "Vacante vencida",
    },
  });
  const jobs = activeVacancies([within, older], SUPABASE_URL, NOW);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].id, within.id);
  assert.equal(jobs[0].status, "Procesada");
  assert.equal(jobs[1].status, "Vencida");
  assert.equal(jobs[1].imageUrl, "/assets/img/empleo-placeholder.svg");
});

test("uses the placeholder when a publication has no valid image", () => {
  const jobs = activeVacancies([
    publication({ id: "ffffffff-1234-1234-1234-123456789abc", imagen_url: "" }),
    publication({
      id: "11111111-2222-3333-4444-555555555555",
      imagen_url: "javascript:alert(1)",
      texto_ia: {
        ...publication().texto_ia,
        titulo: "Imagen inválida",
      },
    }),
  ], SUPABASE_URL, NOW);
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((job) => job.imageUrl === "/assets/img/empleo-placeholder.svg"));
});

test("displays procesada and vencida states but excludes no_vacante and other states", () => {
  const jobs = activeVacancies([
    publication({ estado: "Procesada" }),
    publication({
      id: "88888888-2222-3333-4444-555555555555",
      estado: "Vencida",
      texto_ia: {
        ...publication().texto_ia,
        titulo: "Vacante vencida",
      },
    }),
    publication({
      id: "77777777-2222-3333-4444-555555555555",
      estado: "no_vacante",
      texto_ia: {
        ...publication().texto_ia,
        titulo: "Registro no vacante",
      },
    }),
    publication({
      id: "99999999-2222-3333-4444-555555555555",
      estado: "No vacante",
      texto_ia: {
        ...publication().texto_ia,
        titulo: "Registro que no es vacante",
      },
    }),
    publication({
      id: "66666666-2222-3333-4444-555555555555",
      estado: "Pendiente",
      texto_ia: {
        ...publication().texto_ia,
        titulo: "Registro pendiente",
      },
    }),
  ], SUPABASE_URL, NOW);
  assert.deepEqual(jobs.map((job) => job.status), ["Procesada", "Vencida"]);
});

test("muestra vacantes vencidas por defecto en lugar de reutilizar la caché antigua vacía", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map([
    ["https://grupoavitar.com/empleos", new Response("<p>No hay vacantes</p>")],
    [
      "https://grupoavitar.com/__cache/vacantes-procesadas-v4-inicial-50",
      new Response("[]"),
    ],
    [
      "https://grupoavitar.com/__cache/public-v3/empleos",
      new Response('<option value="no_vacante">No vacante</option>'),
    ],
  ]);
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  let supabaseReads = 0;
  globalThis.fetch = async () => {
    supabaseReads += 1;
    return new Response(JSON.stringify([
      publication({ estado: "Vencida", imagen_url: null }),
    ]), {
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const response = await worker.fetch(new Request("https://grupoavitar.com/empleos"), {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(supabaseReads, 1);
    assert.match(html, /jobs-card-label-expired">Vencida/);
    assert.match(html, /<option value="vencida">Vencidas<\/option>/);
    assert.doesNotMatch(html, /no_vacante/i);
    assert.match(html, /empleo-placeholder\.svg/);
    assert.doesNotMatch(html, /No hay ofertas laborales publicadas/);
    assert.ok([...cache.keys()].some((key) => key.includes("vacantes-procesadas-v5-inicial-50")));
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("refuses a Supabase service-role key and accepts public keys", () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  assert.equal(isPublicSupabaseKey(`header.${encode({ role: "service_role" })}.signature`), false);
  assert.equal(isPublicSupabaseKey(`header.${encode({ role: "anon" })}.signature`), true);
  assert.equal(isPublicSupabaseKey("sb_publishable_example"), true);
  assert.equal(isServiceRoleKey(`header.${encode({ role: "service_role" })}.signature`), true);
  assert.equal(isServiceRoleKey("sb_secret_example"), true);
  assert.equal(isServiceRoleKey(undefined), false);
});

test("rechaza claves de servicio en el Worker público", async () => {
  const previousFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("no debería consultar Supabase");
  };
  const logs = [];
  const previousError = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    for (const [name, value] of Object.entries({
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      SUPABASE_SECRET_KEY: "sb_secret_example",
    })) {
      const response = await worker.fetch(new Request("https://grupoavitar.com/empleos"), {
        SUPABASE_URL,
        SUPABASE_ANON_KEY: ANON_KEY,
        SITE_URL: "https://grupoavitar.com",
        [name]: value,
      });
      assert.equal(response.status, 503);
      assert.match(await response.text(), /No fue posible cargar las ofertas/);
      assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    }
    assert.equal(fetchCalls, 0);
    assert.ok(logs.some((line) => line.includes("Configuración insegura: el Worker público no debe tener claves de servicio")));
    assert.equal(logs.some((line) => line.includes(SERVICE_KEY) || line.includes("sb_secret_example")), false);
  } finally {
    console.error = previousError;
    globalThis.fetch = previousFetch;
  }
});

test("envía solo apikey con claves sb_publishable", async () => {
  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async () => undefined,
      put: async () => {},
    },
  };
  let headers = {};
  globalThis.fetch = async (_url, options) => {
    headers = options.headers;
    return new Response(JSON.stringify([]), { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await worker.fetch(new Request("https://grupoavitar.com/empleos"), {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: "sb_publishable_example",
      SITE_URL: "https://grupoavitar.com",
    });
    assert.equal(response.status, 200);
    assert.equal(headers.apikey, "sb_publishable_example");
    assert.equal(headers.Authorization, undefined);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("renders listings and job detail as server HTML with canonical metadata", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  let supabaseReads = 0;
  let forwardedKey = "";
  let publicationQuery;
  globalThis.fetch = async (request, options) => {
    supabaseReads += 1;
    publicationQuery = new URL(request);
    forwardedKey = options.headers.apikey;
    return new Response(JSON.stringify([
      publication(),
      publication({
        id: "aaaaaaaa-1234-1234-1234-123456789abc",
        fecha_publicacion: "2026-11-13T12:00:00.000Z",
        imagen_url: "post/auxiliar.jpg",
        texto_ocr: "OCR_ONLY_TEXT_DO_NOT_RENDER",
        texto_ia: {
          cargo: "Auxiliar de bodega",
          titulo: "Auxiliar de bodega",
          empresa: "Vaz Perfumes",
          salario: "No disponible",
          contacto: {
            link: "No disponible",
            correo: "No disponible",
            telefono: "No disponible",
          },
          ubicacion: "Cartagena",
          requisitos: ["Disponibilidad inmediata"],
          descripcion: "Apoyo en inventario.",
          tipo_contrato: "No disponible",
        },
        metadata: {},
      }),
      publication({
        id: "cccccccc-1234-1234-1234-123456789abc",
        fecha_publicacion: "2026-11-12T12:00:00.000Z",
        estado: "Vencida",
        imagen_url: "",
        texto_ocr: "",
        texto_ia: {
          cargo: "Sin imagen",
          titulo: "Sin imagen",
          empresa: "Vaz Perfumes",
          salario: "No disponible",
          contacto: {},
          ubicacion: "Bogota",
          requisitos: [],
          descripcion: "Vacante sin imagen.",
          tipo_contrato: "No disponible",
        },
        metadata: {},
      }),
    ]), {
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const env = {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
    };
    const listing = await worker.fetch(
      new Request("https://grupoavitar.com/empleos"),
      env,
    );
    const listingHtml = await listing.text();
    assert.equal(listing.status, 200);
    assert.match(listingHtml, /<h1>Encuentra una oportunidad/);
    assert.match(listingHtml, /href="\/about">Nosotros/);
    assert.match(listingHtml, /href="\/services">Servicios/);
    assert.match(listingHtml, /href="\/empleos" aria-current="page">Empleos/);
    assert.match(listingHtml, /href="\/contact">Contacto/);
    assert.match(listingHtml, /id="mainNav"/);
    assert.match(listingHtml, /\/assets\/js\/main\.js/);
    assert.match(listingHtml, /<footer class="footer-nexora">/);
    assert.match(listingHtml, /logo1\.png/);
    assert.match(listingHtml, /href="\/privacidad"/);
    assert.match(listingHtml, /Escribir por WhatsApp/);
    assert.match(listingHtml, /href="\/assets\/favicon\/favicon-32x32\.png"/);
    assert.match(listingHtml, /href="\/assets\/favicon\/favicon\.ico"/);
    assert.match(listingHtml, /googletagmanager\.com\/gtag\/js\?id=G-29YCBD5TL9/);
    assert.match(listingHtml, /gtag\('config', 'G-29YCBD5TL9'\)/);
    assert.match(listingHtml, /GTM-WML4WJG8/);
    assert.match(listingHtml, /googletagmanager\.com\/ns\.html\?id=GTM-WML4WJG8/);
    assert.doesNotMatch(listingHtml, /vacancy_whatsapp_click|view_vacancy/);
    assert.doesNotMatch(listingHtml, /Se busca panadero artesanal|OCR_ONLY_TEXT_DO_NOT_RENDER/);
    assert.match(listingHtml, /<link rel="canonical" href="https:\/\/grupoavitar\.com\/empleos">/);
    assert.match(listingHtml, /panadero-artesanal-santa-marta-12345678/);
    assert.match(listingHtml, /jobs-card-label-expired">Vencida/);
    assert.match(listingHtml, /src="https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/imagenes_posts\/post\/foto\.jpg"/);
    assert.match(listingHtml, /class="jobs-card-media-link" href="https:\/\/grupoavitar\.com\/empleos\/panadero-artesanal-santa-marta-12345678"/);
    assert.match(listingHtml, /empleo-placeholder\.svg/);
    assert.doesNotMatch(listingHtml, /kit\.fontawesome\.com/);
    assert.match(listingHtml, /integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW\+ALEwIH"/);
    assert.match(listingHtml, /integrity="sha384-XGjxtQfXaH2tnPFa9x\+ruJTuLE3Aa6LhHSWRr1XeTyhezb4abCG4ccI5AkVDxqC\+"/);
    assert.match(listingHtml, /<!-- TODO: URL redes -->/);
    assert.doesNotMatch(listingHtml, /href="#" class="social-icon"/);
    assert.match(listingHtml, /Ver detalle/);
    assert.match(listingHtml, /bi bi-arrow-right/);
    assert.doesNotMatch(listingHtml, /wa\.me\/573019441676\?text=/);

    const filteredListing = await worker.fetch(
      new Request(
        "https://grupoavitar.com/empleos?q=auxiliar&ciudad=cartagena&desde=2026-11-13&hasta=2026-11-13",
      ),
      env,
    );
    const filteredHtml = await filteredListing.text();
    assert.equal(filteredListing.status, 200);
    assert.match(filteredHtml, /<meta name="robots" content="noindex,follow">/);
    assert.match(filteredHtml, /value="auxiliar"/);
    assert.match(filteredHtml, /value="cartagena"/);
    assert.match(filteredHtml, /value="2026-11-13"/);
    assert.match(filteredHtml, /Auxiliar de bodega/);
    assert.doesNotMatch(filteredHtml, /Panadero artesanal/);

    const expiredListing = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?estado=vencida"),
      env,
    );
    const expiredHtml = await expiredListing.text();
    assert.equal(expiredListing.status, 200);
    assert.match(expiredHtml, /<option value="vencida" selected>Vencidas<\/option>/);
    assert.match(expiredHtml, /<option value="procesada">Procesadas<\/option>/);
    assert.doesNotMatch(expiredHtml, /<option[^>]*no_vacante/i);
    assert.equal((expiredHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 1);
    assert.match(expiredHtml, /Sin imagen/);
    assert.doesNotMatch(expiredHtml, /Panadero artesanal/);

    const activeListing = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?estado=procesada"),
      env,
    );
    const activeHtml = await activeListing.text();
    assert.equal(activeListing.status, 200);
    assert.match(activeHtml, /<option value="procesada" selected>Procesadas<\/option>/);
    assert.equal((activeHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 2);
    assert.doesNotMatch(activeHtml, /Sin imagen/);

    const invalidDateFilter = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?desde=2026-02-31"),
      env,
    );
    assert.equal(invalidDateFilter.status, 400);

    const detail = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/panadero-artesanal-santa-marta-12345678"),
      env,
    );
    const detailHtml = await detail.text();
    assert.equal(detail.status, 200);
    assert.match(detailHtml, /googletagmanager\.com\/gtag\/js\?id=G-29YCBD5TL9/);
    assert.match(detailHtml, /gtag\('config', 'G-29YCBD5TL9'\)/);
    assert.match(detailHtml, /GTM-WML4WJG8/);
    assert.match(detailHtml, /pushToDataLayer\("vacancy_resume_service_click"\)/);
    assert.match(detailHtml, /class="jobs-detail-image-trigger" data-bs-toggle="modal" data-bs-target="#vacancyApplyModal"/);
    assert.match(detailHtml, /class="jobs-detail-actions">[\s\S]*?data-bs-target="#vacancyApplyModal"[\s\S]*?id="vacancy-resume-cta" class="btn jobs-detail-resume-button" href="\/servicio-hdv"/);
    assert.match(detailHtml, /class="jobs-detail-main"[\s\S]*?class="jobs-detail-sidebar"[\s\S]*?class="jobs-detail-apply"[\s\S]*?class="jobs-detail-description"/);
    assert.match(detailHtml, /data-bs-toggle="modal" data-bs-target="#vacancyApplyModal"/);
    assert.match(detailHtml, /id="vacancyApplyModal"/);
    assert.match(detailHtml, /Tu postulación está en la imagen/);
    assert.match(detailHtml, /Contacta directamente al anunciante/);
    assert.match(detailHtml, /¿Quieres que te ayudemos a crear tu hoja de vida para esta vacante\?/);
    assert.match(detailHtml, /Conoce el servicio y solicítalo desde nuestra página web/);
    assert.match(detailHtml, /id="vacancy-resume-modal-cta" class="btn jobs-apply-modal-resume-cta" href="\/servicio-hdv"/);
    assert.match(detailHtml, /class="modal-footer jobs-apply-modal-footer">[\s\S]*?id="vacancy-resume-modal-cta"/);
    assert.match(detailHtml, /class="jobs-apply-modal-image" src="https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/imagenes_posts\/post\/foto\.jpg"/);
    assert.match(detailHtml, /id="vacancy-image-unavailable" class="jobs-detail-unavailable" hidden/);
    assert.match(detailHtml, /gtag\("event", "view_vacancy", vacancy\)/);
    assert.match(detailHtml, /gtag\("event", "vacancy_resume_service_click", vacancy\)/);
    assert.doesNotMatch(detailHtml, /vacancy_whatsapp_click|vacancy-whatsapp-cta/);
    assert.match(detailHtml, /"vacancy_title":"Panadero artesanal"/);
    assert.match(detailHtml, /"vacancy_slug":"panadero-artesanal-santa-marta-12345678"/);
    assert.match(detailHtml, /"vacancy_company":"Vaz Perfumes"/);
    assert.match(detailHtml, /"vacancy_location":"Santa Marta"/);
    assert.match(detailHtml, /<h1 class="jobs-detail-title">Panadero artesanal<\/h1>/);
    assert.doesNotMatch(detailHtml, /itemscope itemtype="https:\/\/schema\.org\/Article"/);
    assert.doesNotMatch(detailHtml, /itemprop="headline"|itemprop="description"/);
    assert.match(detailHtml, /Procesada/);
    assert.match(detailHtml, /Este portal es informativo/);
    assert.match(detailHtml, /href="\/terminos">Leer Términos y Condiciones<\/a>/);
    assert.match(detailHtml, /jobs-detail-grid/);
    assert.match(detailHtml, /Información clave/);
    assert.doesNotMatch(detailHtml, /wa\.me\/573019441676\?text=/);
    assert.match(detailHtml, /Crear hoja de vida/);
    assert.match(detailHtml, /property="og:image"/);
    assert.doesNotMatch(detailHtml, /Se busca panadero artesanal|OCR_ONLY_TEXT_DO_NOT_RENDER|\*\*/);

    const noImageDetail = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/sin-imagen-bogota-cccccccc"),
      env,
    );
    const noImageDetailHtml = await noImageDetail.text();
    assert.equal(noImageDetail.status, 200);
    assert.match(noImageDetailHtml, /Vencida/);
    assert.match(noImageDetailHtml, /empleo-placeholder\.svg/);
    assert.match(detailHtml, /Descripción/);

    const sitemap = await worker.fetch(
      new Request("https://grupoavitar.com/sitemap.xml"),
      env,
    );
    const sitemapXml = await sitemap.text();
    assert.equal(sitemap.status, 200);
    for (const path of [
      "/",
      "/about",
      "/contact",
      "/cookies",
      "/privacidad",
      "/services",
      "/terminos",
      "/servicio-ajt",
      "/servicio-ats",
      "/servicio-cdr",
      "/servicio-ctp",
      "/servicio-ctr",
      "/servicio-drp",
      "/servicio-ebk",
      "/servicio-hdv",
      "/servicio-hfp",
      "/servicio-hvm",
      "/empleos",
      "/empleos/panadero-artesanal-santa-marta-12345678",
      "/empleos/auxiliar-de-bodega-cartagena-aaaaaaaa",
    ]) {
      assert.ok(sitemapXml.includes(`<loc>https://grupoavitar.com${path}</loc>`), path);
    }

    assert.equal(supabaseReads, 2);
    assert.match(publicationQuery.searchParams.get("select"), /estado/);
    assert.equal(publicationQuery.searchParams.has("fecha_publicacion"), false);
    assert.equal(publicationQuery.searchParams.has("imagen_url"), false);
    assert.equal(forwardedKey, ANON_KEY);
    assert.equal(detailHtml.includes(SERVICE_KEY), false);
    assert.equal(noImageDetailHtml.includes(SERVICE_KEY), false);
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("limits the initial load to 50 recent jobs and searches the full set without pagination", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  const cities = ["Cali", "Bogotá", "Medellín", "Barranquilla", "Cartagena", "Cúcuta", "Pereira", "Manizales"];
  const posts = Array.from({ length: 51 }, (_, index) => {
    const number = index + 1;
    return publication({
      id: `${String(number).padStart(8, "0")}-1234-1234-1234-123456789abc`,
      estado: number === 51 ? "Vencida" : "Procesada",
      texto_ocr: "OCR_ONLY_TEXT_DO_NOT_RENDER",
      texto_ia: {
        cargo: `Auxiliar ${number}`,
        titulo: `Auxiliar ${number}`,
        empresa: "Vaz Perfumes",
        salario: "No disponible",
        contacto: {
          link: "No disponible",
          correo: "No disponible",
          telefono: "No disponible",
        },
        ubicacion: cities[number % cities.length],
        requisitos: ["Disponibilidad inmediata"],
        descripcion: `Auxiliar ${number} con disponibilidad inmediata.`,
        tipo_contrato: "No disponible",
      },
      imagen_url: number === 51 ? null : "post/auxiliar.jpg",
      metadata: {},
    });
  });
  let supabaseReads = 0;
  const requestedLimits = [];
  const supabaseOrFilters = [];
  globalThis.fetch = async (requestUrl) => {
    supabaseReads += 1;
    const query = new URL(requestUrl);
    const limit = Number(query.searchParams.get("limit"));
    const offset = Number(query.searchParams.get("offset") || 0);
    requestedLimits.push({ limit, offset });
    supabaseOrFilters.push(...query.searchParams.getAll("or"));
    return new Response(JSON.stringify(posts.slice(offset, offset + limit)), {
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const env = {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
      ASSETS: {
        fetch: async () => new Response(
          "<!doctype html><html><head><!-- HOME_SEO --></head><body><!-- FEATURED_JOBS --></body></html>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        ),
      },
    };
    const listing = await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    const listingHtml = await listing.text();
    assert.equal(listing.status, 200);
    assert.equal((listingHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 50);
    assert.match(listingHtml, /Mostrando 50 en esta vista/);
    assert.match(listingHtml, /<link rel="canonical" href="https:\/\/grupoavitar\.com\/empleos">/);
    assert.doesNotMatch(listingHtml, /aria-label="Paginación"|\?page=/);
    assert.deepEqual(requestedLimits[0], { limit: 1000, offset: 0 });
    assert.deepEqual(supabaseOrFilters, []);

    const expiredOnly = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?estado=vencida"),
      env,
    );
    const expiredOnlyHtml = await expiredOnly.text();
    assert.equal(expiredOnly.status, 200);
    assert.equal(
      (expiredOnlyHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length,
      1,
    );
    assert.match(expiredOnlyHtml, /Auxiliar 51/);
    assert.match(expiredOnlyHtml, /empleo-placeholder\.svg/);
    assert.deepEqual(requestedLimits[1], { limit: 1000, offset: 0 });

    const searchOne = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?q=Auxiliar%2051"),
      env,
    );
    const searchOneHtml = await searchOne.text();
    assert.equal((searchOneHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 1);
    assert.match(searchOneHtml, /Auxiliar 51/);
    assert.deepEqual(requestedLimits[1], { limit: 1000, offset: 0 });

    const searchAll = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?q=Auxiliar"),
      env,
    );
    const searchAllHtml = await searchAll.text();
    assert.equal((searchAllHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 51);
    assert.match(searchAllHtml, /Auxiliar 51/);
    assert.match(searchAllHtml, /<link rel="canonical" href="https:\/\/grupoavitar\.com\/empleos">/);
    assert.doesNotMatch(searchAllHtml, /aria-label="Paginación"|\?page=/);

    const homepage = await worker.fetch(new Request("https://grupoavitar.com/"), env);
    const homepageHtml = await homepage.text();
    assert.equal(homepage.status, 200);
    assert.equal((homepageHtml.match(/<article class="col-md-4 col-xl-3">/g) || []).length, 12);
    assert.equal((homepageHtml.match(/class="home-featured-card"/g) || []).length, 12);
    assert.doesNotMatch(homepageHtml, /home-featured-description/);
    assert.match(homepageHtml, /Auxiliar 12/);
    assert.doesNotMatch(homepageHtml, /Auxiliar 13/);
    assert.match(homepageHtml, /<form class="home-jobs-search" action="\/empleos" method="get" role="search">/);
    assert.match(homepageHtml, /<strong>50<\/strong> vacantes publicadas/);
    assert.match(homepageHtml, /<section class="home-cities" aria-labelledby="home-cities-title">/);
    assert.equal((homepageHtml.match(/class="home-city-card"/g) || []).length, 6);
    assert.match(homepageHtml, /href="https:\/\/grupoavitar\.com\/empleos\/ciudad\//);
    assert.match(homepageHtml, /class="home-city-media"><img src="https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/imagenes_posts\/post\/auxiliar\.jpg"/);
    assert.match(homepageHtml, /<div class="home-jobs-results-head">[\s\S]*Selección reciente[\s\S]*Vacantes destacadas[\s\S]*class="home-jobs-results-link"/);
    assert.match(homepageHtml, /"@type":"WebSite"/);
    assert.match(homepageHtml, /"@type":"SearchAction"/);
    assert.match(homepageHtml, /empleos\?q=\{search_term_string\}/);
    assert.doesNotMatch(homepageHtml, /FEATURED_JOBS|HOME_SEO/);
    assert.equal(supabaseReads, 2);
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("sin paginación muestra todas las coincidencias en una sola vista", async () => {
  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  const posts = Array.from({ length: 120 }, (_, index) => {
    const number = index + 1;
    const prefix = (0x30000000 + number).toString(16).padStart(8, "0");
    return publication({
      id: `${prefix}-1234-1234-1234-123456789abc`,
      texto_ia: {
        cargo: `Profesional ${number}`,
        titulo: `Profesional ${number}`,
        empresa: "Vaz Perfumes",
        salario: "No disponible",
        contacto: {
          link: "No disponible",
          correo: "No disponible",
          telefono: "No disponible",
        },
        ubicacion: "Bogotá",
        requisitos: ["Disponibilidad inmediata"],
        descripcion: `Profesional ${number} con disponibilidad inmediata.`,
        tipo_contrato: "No disponible",
      },
      imagen_url: "post/paginacion.jpg",
    });
  });
  const requestedLimits = [];
  globalThis.fetch = async (requestUrl) => {
    const query = new URL(requestUrl);
    const limit = Number(query.searchParams.get("limit"));
    const offset = Number(query.searchParams.get("offset") || 0);
    requestedLimits.push(limit);
    return new Response(JSON.stringify(posts.slice(offset, offset + limit)), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const env = {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON_KEY,
    SITE_URL: "https://grupoavitar.com",
  };
  try {
    const search = await worker.fetch(
      new Request("https://grupoavitar.com/empleos?q=Profesional"),
      env,
    );
    const searchHtml = await search.text();
    assert.equal(search.status, 200);
    assert.equal((searchHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 120);
    assert.match(searchHtml, /<link rel="canonical" href="https:\/\/grupoavitar\.com\/empleos">/);
    assert.doesNotMatch(searchHtml, /aria-label="Paginación"|\?page=/);
    assert.deepEqual(requestedLimits, [1000]);

    const listing = await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    const listingHtml = await listing.text();
    assert.equal(listing.status, 200);
    assert.equal((listingHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 50);
    assert.doesNotMatch(listingHtml, /aria-label="Paginación"|\?page=/);
    assert.deepEqual(requestedLimits, [1000, 1000]);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("serves robots.txt without querying Supabase", async () => {
  const response = await worker.fetch(
    new Request("https://grupoavitar.com/robots.txt"),
    { SITE_URL: "https://grupoavitar.com" },
  );
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Sitemap: https:\/\/grupoavitar\.com\/sitemap\.xml/);
});

test("la caché pública usa claves anónimas y rechaza claves de servicio", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  let supabaseReads = 0;
  globalThis.fetch = async () => {
    supabaseReads += 1;
    return new Response(JSON.stringify([publication()]), {
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const env = {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
    };
    await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    const secondPage = await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    assert.match(await secondPage.text(), /class="col-md-6 col-xl-4"/);
    const blocked = await worker.fetch(new Request("https://grupoavitar.com/empleos"), {
      ...env,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    });
    assert.equal(blocked.status, 503);
    assert.equal(supabaseReads, 1);
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("getActiveVacancies consulta una sola vez por minuto sin filtros de Supabase", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map();
  const requestedUrls = [];
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  globalThis.fetch = async (url) => {
    requestedUrls.push(new URL(String(url)));
    return new Response(JSON.stringify([publication()]), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const env = { SUPABASE_URL, SUPABASE_ANON_KEY: ANON_KEY, SITE_URL: "https://grupoavitar.com" };
  try {
    const first = await getActiveVacancies(env, new Date("2026-11-15T12:00:10.000Z"));
    const second = await getActiveVacancies(env, new Date("2026-11-15T12:00:59.000Z"));
    assert.deepEqual(second, first);
    assert.equal(requestedUrls.length, 1);
    assert.equal(requestedUrls[0].searchParams.get("limit"), "1000");
    assert.equal(requestedUrls[0].searchParams.getAll("or").length, 0);
    assert.equal(requestedUrls[0].searchParams.getAll("offset").length, 0);
    assert.ok(cache.size > 0);
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("getActiveVacancies usa caché anterior hasta 10 minutos y luego falla", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const previousWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  globalThis.fetch = async () => new Response(JSON.stringify([publication()]), {
    headers: { "Content-Type": "application/json" },
  });
  const env = { SUPABASE_URL, SUPABASE_ANON_KEY: ANON_KEY, SITE_URL: "https://grupoavitar.com" };
  try {
    await getActiveVacancies(env, new Date("2026-11-15T12:00:00.000Z"));
    globalThis.fetch = async () => {
      throw new Error("Supabase no disponible");
    };
    const fallback = await getActiveVacancies(env, new Date("2026-11-15T12:09:00.000Z"));
    assert.equal(fallback.length, 1);
    assert.ok(warnings.some((line) => line.includes("caché anterior")));
    await assert.rejects(
      getActiveVacancies(env, new Date("2026-11-15T12:11:00.000Z")),
      /Supabase no disponible/,
    );
  } finally {
    console.warn = previousWarn;
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("renders JSON vacancy data in the home, listing and detail server HTML", async () => {
  const previousCache = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, response) => cache.set(request.url, response.clone()),
    },
  };
  const textFilteredQueries = [];
  globalThis.fetch = async (requestUrl) => {
    const query = new URL(String(requestUrl));
    if (query.searchParams.has("or")) textFilteredQueries.push(query.search);
    return new Response(
      JSON.stringify([jsonPublication(), completeJsonPublication()]),
      { headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const env = {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
      ASSETS: {
        fetch: async () => new Response(
          "<!doctype html><html><head><!-- HOME_SEO --></head><body><!-- FEATURED_JOBS --></body></html>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        ),
      },
    };

    const listing = await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    const listingHtml = await listing.text();
    assert.equal(listing.status, 200);
    assert.equal((listingHtml.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 2);
    assert.match(listingHtml, /Empresa:<\/strong> Vaz Perfumes/);
    assert.match(listingHtml, /Ubicación:<\/strong> No disponible/);
    assert.match(listingHtml, /Contrato:<\/strong> No disponible/);
    assert.match(listingHtml, /Contacto:<\/strong> No disponible/);
    assert.match(listingHtml, /Salario: No disponible/);
    assert.match(listingHtml, /Salario: \$1\.200\.000/);
    assert.match(listingHtml, /Requisitos:<\/strong> No disponible/);
    assert.match(listingHtml, /Requisitos:<\/strong> Experiencia en ventas/);
    assert.match(listingHtml, /"@type":"ItemList"/);
    assert.match(listingHtml, /<meta name="robots" content="index,follow">/);

    const detail = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/vaz-perfumes-11111111"),
      env,
    );
    const detailHtml = await detail.text();
    assert.equal(detail.status, 200);
    assert.match(detailHtml, /<h1 class="jobs-detail-title">No disponible<\/h1>/);
    assert.match(detailHtml, /Empresa<\/dt><dd>Vaz Perfumes/);
    assert.match(detailHtml, /Ubicación<\/dt><dd>No disponible/);
    assert.match(detailHtml, /Salario<\/dt><dd>No disponible/);
    assert.match(detailHtml, /Tipo de contrato<\/dt><dd>No disponible/);
    assert.match(detailHtml, /Contacto<\/dt><dd>No disponible/);
    assert.match(detailHtml, /Requisitos<\/h2>\s*<p class="jobs-detail-copy">• No disponible/);
    assert.match(detailHtml, /catálogo de marcas de belleza/);
    assert.doesNotMatch(detailHtml, /"@type":"JobPosting"/);

    const completeDetail = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/asesor-de-ventas-cali-22222222"),
      env,
    );
    const completeHtml = await completeDetail.text();
    assert.equal(completeDetail.status, 200);
    assert.match(completeHtml, /Salario<\/dt><dd>\$1\.200\.000/);
    assert.match(completeHtml, /Tipo de contrato<\/dt><dd>Tiempo completo/);
    assert.match(completeHtml, /300 944 1676/);
    assert.match(completeHtml, /href="https:\/\/wa\.me\/573019441676"/);
    assert.match(completeHtml, /"@type":"JobPosting"/);
    assert.match(completeHtml, /"employmentType":"FULL_TIME"/);

    const home = await worker.fetch(new Request("https://grupoavitar.com/"), env);
    const homeHtml = await home.text();
    assert.equal(home.status, 200);
    assert.equal((homeHtml.match(/<article class="col-md-4 col-xl-3">/g) || []).length, 2);
    assert.equal((homeHtml.match(/class="home-featured-card"/g) || []).length, 2);
    assert.match(homeHtml, /Empresa: Vaz Perfumes/);
    assert.doesNotMatch(homeHtml, /home-featured-description/);
    assert.match(homeHtml, /"@type":"ItemList"/);
    assert.match(homeHtml, /<form class="home-jobs-search" action="\/empleos" method="get" role="search">/);
    assert.match(homeHtml, /<strong>2<\/strong> vacantes publicadas/);
    assert.match(homeHtml, /"@type":"WebSite"/);
    assert.match(homeHtml, /"@type":"SearchAction"/);
    assert.doesNotMatch(homeHtml, /FEATURED_JOBS|HOME_SEO/);
    assert.deepEqual(textFilteredQueries, []);
  } finally {
    globalThis.caches = previousCache;
    globalThis.fetch = previousFetch;
  }
});

test("JobPosting usa datos verificables y el detalle separa postulación del servicio opcional", async () => {
  const base = publication();
  const conRegion = publication({
    id: "55555555-1234-1234-1234-123456789abc",
    texto_ia: {
      ...base.texto_ia,
      ubicacion: "Riohacha, La Guajira",
      salario: "$1.200.000 - $1.500.000",
      tipo_contrato: "Prestación de servicios",
      contacto: { link: "No disponible", correo: "empleos@example.com", telefono: "No disponible" },
    },
  });
  const salarioAmbiguo = publication({
    id: "66666666-1234-1234-1234-123456789abc",
    texto_ia: { ...base.texto_ia, salario: "A convenir", tipo_contrato: "Práctica" },
  });
  const inyeccion = publication({
    id: "77777777-1234-1234-1234-123456789abc",
    texto_ia: {
      ...base.texto_ia,
      descripcion: "Panadero con </script><script>alert(1)</script> y más.",
    },
  });
  const contratos = [
    { prefix: "aaaa1111", tipo: "Término fijo", expected: "FULL_TIME" },
    { prefix: "bbbb2222", tipo: "Medio tiempo", expected: "PART_TIME" },
    { prefix: "cccc3333", tipo: "Contrato temporal", expected: "TEMPORARY" },
    { prefix: "dddd4444", tipo: "Freelance", expected: "CONTRACTOR" },
    { prefix: "eeee5555", tipo: "Aprendiz", expected: "INTERN" },
  ];
  const contratoFilas = contratos.map(({ prefix, tipo }) => publication({
    id: `${prefix}-1234-1234-1234-123456789abc`,
    texto_ia: {
      ...base.texto_ia,
      descripcion: `Vacante con contrato ${tipo}.`,
      tipo_contrato: tipo,
    },
  }));
  const filas = [base, conRegion, salarioAmbiguo, inyeccion, ...contratoFilas];

  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  globalThis.fetch = async () => new Response(JSON.stringify(filas), {
    headers: { "Content-Type": "application/json" },
  });
  const env = {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON_KEY,
    SITE_URL: "https://grupoavitar.com",
  };
  const detalle = async (slug) => {
    const response = await worker.fetch(
      new Request(`https://grupoavitar.com/empleos/${slug}`),
      env,
    );
    assert.equal(response.status, 200, slug);
    return response.text();
  };
  try {
    const baseHtml = await detalle("panadero-artesanal-santa-marta-12345678");
    const baseLd = jsonLdFromHtml(baseHtml, "JobPosting");
    assert.ok(baseLd);
    assert.equal(baseLd.jobLocation.address.addressCountry, "CO");
    assert.equal(baseLd.jobLocation.address.addressLocality, "Santa Marta");
    assert.equal("addressRegion" in baseLd.jobLocation.address, false);
    assert.equal(
      baseLd.validThrough,
      new Date(Date.parse(baseLd.datePosted) + 15 * 24 * 60 * 60 * 1000).toISOString(),
    );
    assert.deepEqual(baseLd.identifier, {
      "@type": "PropertyValue",
      name: "Grupo Avitar",
      value: base.id,
    });
    assert.equal(baseLd.directApply, false);
    assert.equal(baseLd.employmentType, "FULL_TIME");
    assert.equal(baseLd.baseSalary.currency, "COP");
    assert.equal(baseLd.baseSalary.value.value, 1500000);

    const regionHtml = await detalle("panadero-artesanal-riohacha-la-guajira-55555555");
    const regionLd = jsonLdFromHtml(regionHtml, "JobPosting");
    assert.ok(regionLd);
    assert.equal(regionLd.jobLocation.address.addressLocality, "Riohacha");
    assert.equal(regionLd.jobLocation.address.addressRegion, "La Guajira");
    assert.equal(regionLd.employmentType, "CONTRACTOR");
    assert.equal(regionLd.baseSalary.value.minValue, 1200000);
    assert.equal(regionLd.baseSalary.value.maxValue, 1500000);
    assert.match(regionHtml, /empleos@example\.com/);
    assert.match(
      regionHtml,
      /mailto:contacto@grupoavitar\.com\?subject=Reporte%20de%20vacante%3A%20panadero-artesanal-riohacha-la-guajira-55555555/,
    );

    const ambiguoHtml = await detalle("panadero-artesanal-santa-marta-66666666");
    const ambiguoLd = jsonLdFromHtml(ambiguoHtml, "JobPosting");
    assert.ok(ambiguoLd);
    assert.equal("baseSalary" in ambiguoLd, false);
    assert.equal(ambiguoLd.employmentType, "INTERN");

    const inyeccionHtml = await detalle("panadero-artesanal-santa-marta-77777777");
    const inyeccionLd = jsonLdFromHtml(inyeccionHtml, "JobPosting");
    assert.ok(inyeccionLd);
    assert.match(inyeccionLd.description, /&lt;\/script&gt;/);
    assert.doesNotMatch(inyeccionHtml, /<\/script><script>alert\(1\)/);

    for (const { prefix, expected } of contratos) {
      const html = await detalle(`panadero-artesanal-santa-marta-${prefix}`);
      const ld = jsonLdFromHtml(html, "JobPosting");
      assert.ok(ld);
      assert.equal(ld.employmentType, expected);
    }

    const applyIndex = baseHtml.indexOf("Cómo postularte");
    const optionalIndex = baseHtml.indexOf("Servicio opcional e independiente del proceso de selección.");
    const infoIndex = baseHtml.indexOf("Información clave");
    assert.ok(applyIndex > -1 && optionalIndex > applyIndex && infoIndex > optionalIndex);
    assert.ok(
      baseHtml.indexOf("jobs-detail-visual") < applyIndex &&
        applyIndex < baseHtml.indexOf("Descripción de la vacante"),
    );
    assert.match(baseHtml, /Crear hoja de vida/);
    assert.match(baseHtml, /pushToDataLayer\("vacancy_resume_service_click"\)/);
    assert.match(baseHtml, /id="vacancyApplyModal"/);
    assert.doesNotMatch(baseHtml, /itemscope itemtype="https:\/\/schema\.org\/Article"/);
    assert.doesNotMatch(baseHtml, /itemprop="headline"|itemprop="description"/);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("ciudades agrupan variantes, publican solo con tres vacantes y enlazan las seis principales", async () => {
  const citySpecs = [
    { label: "Bogotá", locations: ["Bogotá, Bogotá D.C.", "Bogotá, Bogotá D.C.", "Bogota, Bogota D.C."] },
    { label: "Barranquilla", locations: ["Barranquilla, Atlántico", "Barranquilla, Atlántico", "Barranquilla, Atlantico"] },
    { label: "Bucaramanga", locations: ["Bucaramanga, Santander", "Bucaramanga, Santander", "Bucaramanga, Santander"] },
    { label: "Cali", locations: ["Cali, Valle del Cauca", "Cali, Valle del Cauca", "Cali, Valle del Cauca"] },
    { label: "Cartagena", locations: ["Cartagena, Bolívar", "Cartagena, Bolívar", "Cartagena, Bolivar"] },
    { label: "Medellín", locations: ["Medellín, Antioquia", "Medellín, Antioquia", "Medellin, Antioquia"] },
    { label: "Pereira", locations: ["Pereira, Risaralda", "Pereira, Risaralda"] },
  ];
  const posts = [];
  let index = 0;
  for (const spec of citySpecs) {
    for (const location of spec.locations) {
      index += 1;
      const prefix = (0x20000000 + index).toString(16).padStart(8, "0");
      posts.push(publication({
        id: `${prefix}-1234-1234-1234-123456789abc`,
        texto_ia: {
          cargo: `Auxiliar ${index}`,
          titulo: `Auxiliar ${index}`,
          empresa: `Empresa ${index}`,
          salario: "No disponible",
          contacto: {
            link: "No disponible",
            correo: "No disponible",
            telefono: "No disponible",
          },
          ubicacion: location,
          requisitos: ["Disponibilidad inmediata"],
          descripcion: `Auxiliar ${index} en ${location}.`,
          tipo_contrato: "No disponible",
        },
        imagen_url: "post/ciudad.jpg",
      }));
    }
  }

  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  globalThis.fetch = async () => new Response(JSON.stringify(posts), {
    headers: { "Content-Type": "application/json" },
  });
  const env = {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON_KEY,
    SITE_URL: "https://grupoavitar.com",
    ASSETS: {
      fetch: async () => new Response(
        "<!doctype html><html><head><!-- HOME_SEO --></head><body><!-- FEATURED_JOBS --></body></html>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      ),
    },
  };
  try {
    const response = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/ciudad/bogota"),
      env,
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /<h1>Empleos en Bogotá<\/h1>/);
    assert.match(html, /Hay 3 vacantes publicadas en Bogotá, publicadas por 3 empresas/);
    assert.match(html, /<title>Empleos en Bogotá: 3 vacantes publicadas \| Grupo Avitar<\/title>/);
    assert.match(
      html,
      /<link rel="canonical" href="https:\/\/grupoavitar\.com\/empleos\/ciudad\/bogota">/,
    );
    assert.equal((html.match(/<article class="col-md-6 col-xl-4">/g) || []).length, 3);
    const itemList = jsonLdFromHtml(html, "ItemList");
    const breadcrumb = jsonLdFromHtml(html, "BreadcrumbList");
    assert.ok(itemList);
    assert.ok(breadcrumb);
    assert.equal(itemList.itemListElement.length, 3);
    assert.match(itemList.itemListElement[0].url, /\/empleos\/auxiliar-1-/);
    assert.equal(breadcrumb.itemListElement[2].name, "Bogotá");
    assert.equal(breadcrumb.itemListElement[2].item, "https://grupoavitar.com/empleos/ciudad/bogota");

    const sinTres = await worker.fetch(
      new Request("https://grupoavitar.com/empleos/ciudad/pereira"),
      env,
    );
    const sinTresHtml = await sinTres.text();
    assert.equal(sinTres.status, 404);
    assert.match(sinTresHtml, /<meta name="robots" content="noindex,follow">/);
    assert.match(sinTresHtml, /No encontramos vacantes suficientes en esta ciudad/);

    const listing = await worker.fetch(new Request("https://grupoavitar.com/empleos"), env);
    const listingHtml = await listing.text();
    const home = await worker.fetch(new Request("https://grupoavitar.com/"), env);
    const homeHtml = await home.text();
    const sitemap = await worker.fetch(new Request("https://grupoavitar.com/sitemap.xml"), env);
    const sitemapXml = await sitemap.text();
    for (const path of [
      "/empleos/ciudad/bogota",
      "/empleos/ciudad/barranquilla",
      "/empleos/ciudad/bucaramanga",
      "/empleos/ciudad/cali",
      "/empleos/ciudad/cartagena",
      "/empleos/ciudad/medellin",
    ]) {
      assert.match(listingHtml, new RegExp(`href="https://grupoavitar\\.com${path}"`));
      assert.match(homeHtml, new RegExp(`href="https://grupoavitar\\.com${path}"`));
      assert.ok(sitemapXml.includes(`<loc>https://grupoavitar.com${path}</loc>`), path);
    }
    assert.match(
      sitemapXml,
      /<loc>https:\/\/grupoavitar\.com\/empleos<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/,
    );
    assert.match(
      sitemapXml,
      /<loc>https:\/\/grupoavitar\.com\/empleos\/ciudad\/bogota<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/,
    );
    assert.doesNotMatch(sitemapXml, /<loc>[^<]*\?/);
    assert.doesNotMatch(listingHtml, /href="https:\/\/grupoavitar\.com\/empleos\/ciudad\/pereira"/);
    assert.doesNotMatch(sitemapXml, /\/empleos\/ciudad\/pereira/);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("el cron de limpieza no elimina filas ni consulta Supabase", async () => {
  const previousFetch = globalThis.fetch;
  const previousLog = console.log;
  const logs = [];
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("el cron no debe consultar Supabase");
  };
  console.log = (...args) => logs.push(args.join(" "));
  try {
    await cleanupWorker.scheduled(
      { scheduledTime: NOW.getTime() },
      {
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
        SITE_URL: "https://grupoavitar.com",
      },
    );
    assert.equal(fetchCalls, 0);
    assert.ok(logs.some((line) => line.includes("Limpieza desactivada")));
  } finally {
    console.log = previousLog;
    globalThis.fetch = previousFetch;
  }
});

test("Google Tag Manager is installed on every static page", () => {
  const root = new URL("../", import.meta.url);
  const files = readdirSync(root).filter((name) => name.endsWith(".html"));
  assert.ok(files.length > 0);
  for (const name of files) {
    const html = readFileSync(new URL(name, root), "utf8");
    assert.match(html, /GTM-WML4WJG8/, name);
    assert.match(html, /googletagmanager\.com\/gtm\.js\?id=/, name);
    assert.match(html, /googletagmanager\.com\/gtag\/js\?id=G-29YCBD5TL9/, name);
    assert.match(html, /googletagmanager\.com\/ns\.html\?id=GTM-WML4WJG8/, name);
    assert.match(html, /integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW\+ALEwIH"/, name);
    assert.match(html, /integrity="sha384-YvpcrYf0tY3lHB60NNkmXc5s9fDVZLESaAA55NDzOxhy9GkcIdslK1eN7N6jIeHz"/, name);
    assert.doesNotMatch(html, /kit\.fontawesome\.com/, name);
    assert.doesNotMatch(html, /href="#" class="social-icon"/, name);
    assert.match(html, /<!-- TODO: URL redes -->/, name);
    assert.doesNotMatch(html, /rel="noopener"(?![a-z])/, name);
    assert.doesNotMatch(html, /arnaldozxc@gmail\.com/, name);
  }
});

test("SEO de páginas estáticas: canonical único, URLs limpias e imágenes locales", () => {
  const root = new URL("../", import.meta.url);
  const files = readdirSync(root).filter((name) => name.endsWith(".html"));
  const titles = [];
  for (const name of files) {
    const html = readFileSync(new URL(name, root), "utf8");
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    assert.ok(title, name);
    titles.push(title);
    assert.match(html, /<link rel="canonical" href="https:\/\/grupoavitar\.com\/[^"]*">/, name);
    assert.doesNotMatch(html, /href="[^"]*\.html/, name);
    assert.doesNotMatch(html, /<meta name="keywords"/, name);
    assert.doesNotMatch(html, /images\.unsplash\.com/, name);
    assert.match(html, /<meta property="og:title"/, name);
    assert.doesNotMatch(html, /informaci  n|Redacci  n|selecci  n|presentaci  n/, name);
  }
  assert.equal(new Set(titles).size, files.length);
});

test("servicio HDV permite explorar modelos y elegir uno antes de solicitar por WhatsApp", () => {
  const html = readFileSync(new URL("../servicio-hdv.html", import.meta.url), "utf8");
  const modelFiles = readdirSync(new URL("../assets/img/hdv/", import.meta.url));
  assert.match(html, /id="hdvModelsCarousel"/);
  assert.equal((html.match(/data-hdv-model="Modelo_[1-7]"/g) || []).length, 7);
  for (let model = 1; model <= 7; model += 1) {
    assert.ok(modelFiles.includes(`Modelo_${model}.png`));
    assert.ok(html.includes(`/assets/img/hdv/Modelo_${model}.png`));
    assert.match(html, new RegExp(`<option value="Modelo_${model}">Modelo ${model}<\\/option>`));
  }
  assert.equal((html.match(/data-bs-target="#hdvModelSelectModal"/g) || []).length, 6);
  assert.match(html, /id="hdvModelSelectModal"/);
  assert.match(html, /id="hdvSelectedModelPreview"/);
  assert.match(html, /Formato ATS/);
  assert.match(html, /documentos de soporte/);
  assert.match(html, /descargar antecedentes/);
  assert.match(html, /30 días de respaldo/);
  assert.match(html, /\$15\.000/);
  assert.match(html, /Sin anticipos/);
  assert.match(html, /Me interesa el " \+ label/);
  assert.match(html, /paquete completo de hoja de vida por \$15\.000 COP/);
  assert.match(html, /encodeURIComponent\(message\)/);
});

test("el layout dinámico carga jobs.css en lugar de estilos en línea", async () => {
  const previousFetch = globalThis.fetch;
  const previousCache = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {} },
  };
  globalThis.fetch = async () => new Response(JSON.stringify([]), {
    headers: { "Content-Type": "application/json" },
  });
  try {
    const response = await worker.fetch(new Request("https://grupoavitar.com/empleos"), {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
      SITE_URL: "https://grupoavitar.com",
    });
    const html = await response.text();
    assert.match(html, /\/assets\/css\/jobs\.css\?v=20261208/);
    assert.doesNotMatch(html, /<style>/);
    assert.match(html, /href="\/about"/);
    assert.doesNotMatch(html, /href="\/[^"]*\.html/);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.caches = previousCache;
  }
});

test("configuración del Worker público usa rutas y deshabilita workers_dev", () => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(config.workers_dev, false);
  assert.ok(config.routes.length > 0);
  assert.equal("triggers" in config, false);
  const jobsCss = readFileSync(new URL("../assets/css/jobs.css", import.meta.url), "utf8");
  const customCss = readFileSync(new URL("../assets/css/custom.css", import.meta.url), "utf8");
  assert.match(jobsCss, /\.jobs-hero \{/);
  assert.match(jobsCss, /\.jobs-card \{/);
  assert.match(jobsCss, /\.jobs-card img \{[^}]*object-fit: contain/);
  assert.match(customCss, /\.home-city-card,\s*\.home-featured-card \{/);
  assert.match(customCss, /\.home-city-media img \{[^}]*object-fit: contain/);
  assert.match(customCss, /\.home-jobs-results-head \{/);
  assert.match(customCss, /\.home-jobs-results-link \{/);
  assert.doesNotMatch(customCss, /\.home-featured-description/);
});

test("_headers replica la CSP y cachea los estáticos", () => {
  const headers = readFileSync(new URL("../_headers", import.meta.url), "utf8");
  assert.match(headers, /Content-Security-Policy: default-src 'self'/);
  assert.match(headers, /img-src 'self' data: https:/);
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /Permissions-Policy: camera=\(\)/);
  assert.match(headers, /Cross-Origin-Opener-Policy: same-origin/);
  assert.match(headers, /\/assets\/\*\n  Cache-Control: public, max-age=604800/);
});

test("las políticas de cookies y privacidad describen GTM y GA4", () => {
  const cookies = readFileSync(new URL("../cookies.html", import.meta.url), "utf8");
  const privacy = readFileSync(new URL("../privacidad.html", import.meta.url), "utf8");
  assert.match(cookies, /Google Tag Manager/);
  assert.match(cookies, /Google Analytics 4/);
  assert.match(cookies, /La medición se usa únicamente para mejorar el sitio/);
  assert.match(privacy, /Google Analytics y Google Tag Manager/);
  assert.match(privacy, /No compartimos con ellos los datos que nos envías/);
});
