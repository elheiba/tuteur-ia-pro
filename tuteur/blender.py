"""Dessine une scène déjà calculée par animation.py. Blender tourne ici sans fenêtre ni carte graphique."""
import math

import bpy
from mathutils import Vector

FOND, TEXTE, ACCENT, COURBE, DOUX = "10243a", "f3f6fa", "ffc857", "5fd3bc", "9db2c8"
MASSES = ["ff7a59", "5fd3bc", "b48cff", "7fb8ff"]
CPK = {"H": "f3f6fa", "C": "4a5563", "N": "4f7dff", "O": "ff4d4d", "F": "7fe07f", "Cl": "3fcf5f", "Br": "b0502f",
       "I": "9050c0", "S": "ffd23f"}


def couleur(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return (*[x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c], 1)


def matiere(h, lumiere=0.0):
    m = bpy.data.materials.new(h)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = couleur(h)
    b.inputs["Roughness"].default_value = .4
    b.inputs["Emission Color"].default_value = couleur(h)
    b.inputs["Emission Strength"].default_value = lumiere
    return m


def _fini(h, lumiere=0.0, lisse=False):
    o = bpy.context.object
    o.data.materials.append(matiere(h, lumiere))
    if lisse:
        bpy.ops.object.shade_smooth()
    return o


def boule(p, r, h):
    bpy.ops.mesh.primitive_uv_sphere_add(location=p, radius=r, segments=48, ring_count=24)
    return _fini(h, .15, True)


def boite(p, dim, h):
    bpy.ops.mesh.primitive_cube_add(location=p, size=1)
    bpy.context.object.scale = dim
    bpy.ops.object.transform_apply(location=False, scale=True)
    o = _fini(h, .15)
    o.modifiers.new("bords", "BEVEL").width = min(dim) * .12
    return o


def tige(a, b, r, h):
    a, b = Vector(a), Vector(b)
    bpy.ops.mesh.primitive_cylinder_add(location=(a + b) / 2, radius=r, depth=(b - a).length)
    bpy.context.object.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    return _fini(h, .1, True)


def texte(p, t, taille, h):
    bpy.ops.object.text_add(location=p, rotation=(math.pi / 2, 0, 0))
    o = bpy.context.object
    o.data.body, o.data.size, o.data.align_x, o.data.align_y = t, taille, "CENTER", "CENTER"
    return _fini(h, 1)


def cle(o, chemin, valeur, image):
    setattr(o, chemin, valeur)
    o.keyframe_insert(chemin, frame=image)


def apparait(o, image):
    taille = o.scale.copy()
    cle(o, "scale", (0, 0, 0), image)
    cle(o, "scale", taille, image + 8)


def nombre(v):
    return f"{v:g}".replace(".", ",")


def doux(t):
    t = max(0, min(1, t))
    return t * t * (3 - 2 * t)


def balance(d, n):
    """Les masses sont fixes sur la barre ; l'appui se déplace jusqu'à l'équilibre."""
    masses, xs = d["masses"], [m["position"] for m in d["masses"]]
    ech, milieu = 6 / (max(xs) - min(xs)), (max(xs) + min(xs)) / 2
    X = lambda x: (x - milieu) * ech
    g, cmax = X(d["g"]), max(m["coefficient"] for m in masses)
    bpy.ops.object.empty_add(location=(0, 0, 0))
    pivot = bpy.context.object
    barre = [boite((0, 0, .1), (7.2, .5, .2), DOUX)]
    etendue = max(xs) - min(xs)
    pas = next(p for k in range(-3, 4) for p in (10.0 ** k, 2 * 10.0 ** k, 5 * 10.0 ** k) if etendue / p <= 8)
    k = 0
    while min(xs) + k * pas <= max(xs) + 1e-9:
        barre.append(boite((X(min(xs) + k * pas), -.27, .1), (.05, .04, .2), FOND))
        k += 1
    for m, h in zip(masses, MASSES):
        c = .55 + .65 * (m["coefficient"] / cmax) ** (1 / 3)
        x = X(m["position"])
        barre += [boite((x, 0, .2 + c / 2), (c, c, c), h), texte((x, -c / 2 - .03, .2 + c / 2), nombre(m["coefficient"]), .5 * c, FOND),
                  texte((x, -.3, .2 + c + .35), m["nom"], .55, TEXTE)]
    bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=.8, radius2=0, depth=1.1, location=(0, 0, -.55),
                                    rotation=(0, 0, math.pi / 4))
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    appui = _fini(ACCENT, .2)
    boite((0, 0, -1.2), (9, 3, .2), "1d3b5c")
    # Départ de l'autre côté du milieu, pour que la barre penche nettement.
    depart = max(-3, min(3, g + (2.4 if g <= 0 else -2.4)))
    debut, fin = int(n * .25), int(n * .7)
    for f in range(1, n + 1):
        p = depart + (g - depart) * doux((f - debut) / (fin - debut))
        # Petite oscillation qui s'amortit au moment où la barre trouve son équilibre.
        angle = .16 * (g - p) / abs(g - depart) * doux(f / (n * .15))
        if f > fin:
            angle += .02 * math.exp(-(f - fin) / 8) * math.sin((f - fin) * .6)
        cle(pivot, "location", (p, 0, 0), f)
        cle(pivot, "rotation_euler", (0, angle, 0), f)
        cle(appui, "location", (p, 0, -.55), f)
    # La barre reste en place horizontalement et tourne autour de l'appui.
    for o in barre:
        o.parent = pivot
        base = o.location.copy()
        for f in range(1, n + 1):
            p = depart + (g - depart) * doux((f - debut) / (fin - debut))
            cle(o, "location", (base.x - p, base.y, base.z), f)
    apparait(texte((g, -1.8, -1.75), "G", .75, TEXTE), fin + 4)
    camera((0, -11, 1.4), (0, 0, .2), 9.4)


def mouvement(d, n):
    """Un objet suit sa trajectoire ; des points marquent son passage à intervalles de temps égaux."""
    pts = d["points"]
    bas = [min(p[i] for p in pts) for i in (0, 1)]
    etendue = [max(p[i] for p in pts) - bas[i] for i in (0, 1)]
    ech = min(6.5 / max(etendue[0], 1e-9), 5 / max(etendue[1], 1e-9))
    P = lambda p: ((p[0] - bas[0] - etendue[0] / 2) * ech, 0, (p[1] - bas[1] - etendue[1] / 2) * ech)
    z0 = -etendue[1] * ech / 2 - .35
    boite((0, .3, z0 - .1), (8, 2, .15), "1d3b5c")
    o = boule(P(pts[0]), .32, ACCENT)
    debut, fin = 8, n - 16
    for f in range(1, n + 1):
        k = round(max(0, min(1, (f - debut) / (fin - debut))) * (len(pts) - 1))
        cle(o, "location", P(pts[k]), f)
    for i in range(13):
        x, y, z = P(pts[round(i * (len(pts) - 1) / 12)])
        apparait(boule((x, .35, z), .09, COURBE), debut + round(i * (fin - debut) / 12))
    camera((0, -11, .4), (0, 0, 0), 8.8)


def molecule(d, n):
    """La molécule tourne sur elle-même : sa forme vient du calcul de répulsion."""
    centre = sum((Vector(p) for p in d["positions"]), Vector()) / len(d["positions"])
    pos = [(Vector(p) - centre) * 2 for p in d["positions"]]
    bpy.ops.object.empty_add()
    axe, objets = bpy.context.object, []
    for p, s in zip(pos, d["atomes"]):
        objets.append(boule(p, .42 if s == "H" else .62, CPK[s]))
    for i, j, ordre in d["liaisons"]:
        cote = (pos[j] - pos[i]).cross(Vector((.3, 1, .2))).normalized() * .17
        for k in range(ordre):
            e = cote * (2 * k - ordre + 1)
            objets.append(tige(pos[i] + e, pos[j] + e, .09, DOUX))
    for o in objets:
        o.parent = axe
    for f in range(1, n + 1):
        cle(axe, "rotation_euler", (.25, 0, 2 * math.pi * f / n), f)
    rayon = max(p.length for p in pos) + .7
    # Légende : une couleur par élément.
    elements = list(dict.fromkeys(d["atomes"]))
    for i, s in enumerate(elements):
        x, z = (i - (len(elements) - 1) / 2) * rayon * .55, -rayon * 1.12
        boule((x - rayon * .09, 0, z), rayon * .07, CPK[s])
        texte((x + rayon * .08, 0, z), s, rayon * .2, TEXTE)
    camera((0, -4 * rayon - 4, 0), (0, 0, -rayon * .12), rayon * 2.75)


def camera(p, cible, largeur):
    bpy.ops.object.camera_add(location=p)
    c = bpy.context.object
    c.rotation_euler = (Vector(cible) - Vector(p)).to_track_quat("-Z", "Y").to_euler()
    c.data.type, c.data.ortho_scale = "ORTHO", largeur
    bpy.context.scene.camera = c


def construire(d, images):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.frame_start, s.frame_end = 1, images
    monde = s.world = bpy.data.worlds.new("fond")
    monde.use_nodes = True
    monde.node_tree.nodes["Background"].inputs[0].default_value = couleur(FOND)
    monde.node_tree.nodes["Background"].inputs[1].default_value = 1
    bpy.ops.object.light_add(type="SUN", rotation=(math.radians(50), math.radians(15), math.radians(25)))
    bpy.context.object.data.energy, bpy.context.object.data.angle = 3, .3
    {"balance": balance, "mouvement": mouvement, "molecule": molecule}[d["scene"]](d, images)
    s.render.engine = "CYCLES"
    s.cycles.samples, s.cycles.use_denoising, s.cycles.max_bounces = 16, True, 3
    s.view_settings.view_transform = "Standard"
    s.render.resolution_x, s.render.resolution_y = 640, 560
    s.render.use_persistent_data = True
    return s


def produire(d, sortie, images, fps):
    s = construire(d, images)
    s.render.fps = fps
    s.render.image_settings.media_type = "VIDEO"
    s.render.ffmpeg.format, s.render.ffmpeg.codec = "MPEG4", "H264"
    s.render.ffmpeg.constant_rate_factor = "HIGH"
    s.render.use_file_extension = False
    s.render.filepath = str(sortie.resolve())
    bpy.ops.render.render(animation=True)
