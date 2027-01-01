//! The tray on the graphics card: `marketing/site/pigment/bed.js`, `pigment-dust.ts`, `pigment-grains.ts` and
//! `pigment-light.ts` over wgpu. It draws into a picture of its own, which is read back: Hayai shows pictures, and has no
//! way to put another program's textures into its window.

use bytemuck::{Pod, Zeroable, bytes_of, cast_slice};
use std::{borrow::Cow, sync::mpsc};
use wgpu::*;

use super::press::{GRIT, MARKS, SIZE, grit, halved, pressed};

const REACH: f32 = 0.44;
/// Klein's blue, in linear light.
const KLEIN: [f32; 3] = [0.0016, 0.0145, 0.43];
/// The ground under full detail.
pub const GROUND: (f64, f64) = (1728.0, 1344.0);
/// The touch layer stays put in the world and wraps: how many texels, over how much of the world.
const TOUCH: u32 = 1280;
const SPAN: f32 = 16.0;
const PICTURE: TextureFormat = TextureFormat::Rgba8Unorm;
const GRAINS: u32 = 90_000;
/// The most dust there can be at once.
pub const DUST: usize = 1400;
/// The start of a row of a picture in a buffer.
const ROW: u32 = COPY_BYTES_PER_ROW_ALIGNMENT;

/// Where the picture is taken from: what it looks at, how much of it, how steeply, and by how much off the middle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Camera {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub pitch: f64,
    pub yaw: f64,
    pub sx: f64,
    pub sy: f64,
}
impl Camera {
    pub fn parts(&mut self) -> [&mut f64; 7] {
        [&mut self.x, &mut self.y, &mut self.w, &mut self.pitch, &mut self.yaw, &mut self.sx, &mut self.sy]
    }
}

/// A camera worked out for a picture of some size.
#[derive(Clone, Copy, Default)]
pub struct Aim {
    eye: [f64; 3],
    lens: [[f64; 3]; 3],
    right: [f64; 3],
    up: [f64; 3],
    ahead: [f64; 3],
    /// Half the field of view across and up, and the shift.
    view: [f64; 4],
    pixel: f64,
    /// The ground that is worked out: x y w h.
    win: [f64; 4],
    centre: [f64; 2],
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Aim {
    /// For a picture of this size, over a ground with this many texels.
    pub fn new(c: &Camera, (wide, high): (f64, f64), (ground_w, ground_h): (f64, f64)) -> Aim {
        let aspect = wide / high;
        let ty = if aspect > 1.0 { 0.27 } else { 0.32 };
        let tx = ty * aspect;
        let far = c.w / (2.0 * tx);
        let f = [c.yaw.sin() * c.pitch.sin(), c.yaw.cos() * c.pitch.sin(), -c.pitch.cos()];
        let r = [c.yaw.cos(), -c.yaw.sin(), 0.0];
        let u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
        let mut aim = Aim {
            eye: [c.x - f[0] * far, c.y - f[1] * far, -f[2] * far],
            lens: [r.map(|v| v * tx), u.map(|v| v * ty), [0, 1, 2].map(|i| f[i] - r[i] * tx * c.sx - u[i] * ty * c.sy)],
            right: r,
            up: u,
            ahead: f,
            view: [tx, ty, c.sx, c.sy],
            pixel: 2.0 * ty / high,
            ..Aim::default()
        };
        let (mut x, mut y) = ((1e9, -1e9), (1e9, -1e9));
        for (nx, ny) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
            for z in [-0.35, 0.35] {
                let (gx, gy) = aim.ray(nx, ny, z);
                x = (gx.min(x.0), gx.max(x.1));
                y = (gy.min(y.0), gy.max(y.1));
            }
        }
        let cell = ((x.1 - x.0 + 0.5) / ground_w).max((y.1 - y.0 + 0.5) / ground_h);
        // As JavaScript rounds.
        let snap = |v: f64| (v / cell + 0.5).floor() * cell;
        let (w, h) = (cell * ground_w, cell * ground_h);
        aim.centre = [(x.0 + x.1) / 2.0, (y.0 + y.1) / 2.0];
        aim.win = [snap(aim.centre[0] - w / 2.0), snap(aim.centre[1] - h / 2.0), w, h];
        aim
    }

    /// Where a point of the picture (-1 to 1, y up) meets the plane at height z.
    pub fn ray(&self, nx: f64, ny: f64, z: f64) -> (f64, f64) {
        let d = [0, 1, 2].map(|i| self.lens[0][i] * nx + self.lens[1][i] * ny + self.lens[2][i]);
        let t = (z - self.eye[2]) / d[2].min(-0.08);
        (self.eye[0] + d[0] * t, self.eye[1] + d[1] * t)
    }

    /// From the world to the picture, -1 to 1 with y up.
    pub fn project(&self, x: f64, y: f64, z: f64) -> (f64, f64) {
        let v = [x - self.eye[0], y - self.eye[1], z - self.eye[2]];
        let depth = dot(self.ahead, v);
        let [tx, ty, sx, sy] = self.view;
        (dot(self.right, v) / depth / tx + sx, dot(self.up, v) / depth / ty + sy)
    }
}

/// Column by column: lean toward the viewer, then roll and heading.
pub fn turn(lean: f64, roll: f64, spin: f64) -> [[f64; 3]; 3] {
    let ((sx, cx), (sy, cy), (sz, cz)) = (lean.sin_cos(), roll.sin_cos(), spin.sin_cos());
    [
        [cz * cy, sz * cy, -sy],
        [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
        [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx],
    ]
}

/// A finger through the powder: from x y to x y.
#[derive(Clone, Copy)]
pub struct Stroke {
    pub line: [f64; 4],
    pub radius: f64,
    pub depth: f64,
}
/// Klein itself.
#[derive(Clone, Copy)]
pub struct Tile {
    pub at: [f64; 3],
    pub size: f64,
    pub turn: [[f64; 3]; 3],
    pub look: [f64; 2],
    pub lid: f64,
}
#[derive(Clone, Copy)]
pub struct Logo {
    pub x: f64,
    pub y: f64,
    pub half: f64,
    pub layer: usize,
    pub rise: f64,
    pub colour: f64,
    pub high: f64,
}
#[derive(Clone, Copy)]
pub struct Wave {
    pub x: f64,
    pub y: f64,
    pub high: f64,
    pub reach: f64,
    pub figure: [f64; 4],
    pub morph: f64,
    pub still: [f64; 3],
}
pub struct Grains {
    pub centre: [f64; 3],
    pub time: f64,
    pub form: f64,
    /// Seconds since it burst, or below 0.
    pub burst: f64,
    pub light: f64,
}
pub struct Light {
    pub bloom: f64,
    pub rays: f64,
    pub beams: f64,
    pub flash: f64,
    /// On the picture, 0 to 1 with y up.
    pub point: [f64; 2],
    pub time: f64,
}
/// One picture.
pub struct Shot {
    pub camera: Camera,
    pub strokes: Vec<Stroke>,
    /// How much of what the fingers did is left, or nothing to leave it be.
    pub heal: Option<f64>,
    pub head: f64,
    pub tile: Option<Tile>,
    pub logos: Vec<Logo>,
    pub wave: Option<Wave>,
    /// x y radius height
    pub shock: Option<[f64; 4]>,
    pub sun: [f64; 3],
    pub pool: [f64; 3],
    pub fade: f64,
    /// x y radius on
    pub rake: [f64; 4],
    pub grains: Option<Grains>,
    /// x y z size alpha
    pub dust: Vec<[f32; 5]>,
    pub light: Option<Light>,
}

// ---- What the shaders are told ----

type V4 = [f32; 4];
fn v4(v: [f64; 4]) -> V4 {
    v.map(|v| v as f32)
}
fn v3(v: [f64; 3]) -> [f32; 3] {
    v.map(|v| v as f32)
}
fn wide(v: [[f64; 3]; 3]) -> [V4; 3] {
    v.map(|v| v4([v[0], v[1], v[2], 0.0]))
}

macro_rules! told {
    ($($name:ident { $($part:ident: $kind:ty),* $(,)? })*) => {$(
        #[repr(C)]
        #[derive(Clone, Copy, Default, Pod, Zeroable)]
        struct $name { $($part: $kind),* }
    )*};
}
told! {
    ToldPath { win: V4, head: f32, reach: f32, _pad: [f32; 2] }
    ToldTouch { centre: [f32; 2], last: [f32; 2], stroke: V4, brush: [f32; 3], span: f32, texel: f32, heal: f32, _pad: [f32; 2] }
    ToldGround {
        win: V4, logo: [V4; MARKS], logo_b: [V4; MARKS], tile: V4, rake: V4, wave: V4, modes: V4, still: V4, shock: V4,
        base: [f32; 3], span: f32, reach: f32, logos: i32, tiles: i32, _pad: f32,
    }
    ToldLamp { win: V4, sun: [f32; 3], _pad: f32 }
    ToldView {
        win: V4, lens: [V4; 3], turn: [V4; 3], tile: V4, face: V4, sun: [f32; 3], pixel: f32, eye: [f32; 3], fade: f32,
        pool: [f32; 3], tiles: i32,
    }
    ToldAir {
        eye: [f32; 3], height: f32, right: [f32; 3], time: f32, up: [f32; 3], form: f32, ahead: [f32; 3], burst: f32,
        lens: V4, centre: [f32; 3], light: f32, sun: [f32; 3], width: f32,
    }
    ToldGlow { amount: V4, point: [f32; 2], by: [f32; 2], least: f32, time: f32, aspect: f32, _pad: f32 }
}
/// Room for what one pass is told, and how many passes a frame has at most.
const TOLD: usize = 512;
const PASSES: usize = 96;

// ---- The card ----

struct Pipelines {
    path: RenderPipeline,
    touch: RenderPipeline,
    compose: RenderPipeline,
    light: RenderPipeline,
    view: RenderPipeline,
    dust: RenderPipeline,
    grains: RenderPipeline,
    copy: RenderPipeline,
    blur: RenderPipeline,
    rays: RenderPipeline,
    join: RenderPipeline,
}
/// What is as large as the ground.
struct Ground {
    size: (u32, u32),
    path: TextureView,
    depth: TextureView,
    height: TextureView,
    colour: TextureView,
    lit: TextureView,
}
/// What is as large as the picture.
struct Screen {
    size: (u32, u32),
    picture: Texture,
    view: TextureView,
    /// A quarter of it each way: the picture, a spare one, and rays.
    small: [TextureView; 3],
    back: Buffer,
}

pub struct Bed {
    device: Device,
    queue: Queue,
    pipelines: Pipelines,
    told: BindGroup,
    told_buffer: Buffer,
    seen: BindGroupLayout,
    samplers: [Sampler; 2],
    grit: TextureView,
    shapes: TextureView,
    tints: TextureView,
    nothing: TextureView,
    touch: [TextureView; 2],
    /// Nothing was ever drawn on it.
    fresh: bool,
    segments: Vec<[f32; 6]>,
    ribbon: Buffer,
    dust: Buffer,
    ground: Ground,
    screen: Screen,
    last: Option<[f64; 2]>,
}

/// What a frame is put together from: the commands so far, and what they are told.
struct Frame {
    encoder: CommandEncoder,
    told: Vec<u8>,
}

fn texture(device: &Device, (width, height): (u32, u32), layers: u32, mips: u32, format: TextureFormat, more: TextureUsages) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: None,
        size: Extent3d { width, height, depth_or_array_layers: layers },
        mip_level_count: mips,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::TEXTURE_BINDING | more,
        view_formats: &[],
        texture_binding_view_dimension: None,
    })
}

impl Bed {
    /// Nothing when this computer has no graphics card for it. `software` also takes one that is made up.
    pub fn new(segments: &[[f32; 6]], size: (u32, u32), software: bool) -> Option<Bed> {
        let instance = Instance::new(InstanceDescriptor::new_without_display_handle());
        let adapter = block(instance.request_adapter(&RequestAdapterOptions {
            power_preference: PowerPreference::HighPerformance,
            ..Default::default()
        }))
        .ok()?;
        if adapter.get_info().device_type == DeviceType::Cpu && !software {
            return None;
        }
        let limits = Limits { max_texture_dimension_2d: 8192, ..Limits::downlevel_defaults() }.using_resolution(adapter.limits());
        let (device, queue) = block(adapter.request_device(&DeviceDescriptor { required_limits: limits, ..Default::default() })).ok()?;
        // What goes wrong is found out from a lost card or a picture that never comes; nothing here may end the app.
        device.on_uncaptured_error(std::sync::Arc::new(|e| eprintln!("pigment: {e}")));

        let told_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: None,
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: ShaderStages::VERTEX_FRAGMENT,
                ty: BindingType::Buffer { ty: BufferBindingType::Uniform, has_dynamic_offset: true, min_binding_size: None },
                count: None,
            }],
        });
        let told_buffer = device.create_buffer(&BufferDescriptor {
            label: None,
            size: (TOLD * PASSES) as u64,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let told = device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &told_layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer(BufferBinding { buffer: &told_buffer, offset: 0, size: BufferSize::new(TOLD as u64) }),
            }],
        });
        let entry = |binding, ty| BindGroupLayoutEntry { binding, visibility: ShaderStages::FRAGMENT, ty, count: None };
        let sampled = |view_dimension| BindingType::Texture { sample_type: TextureSampleType::Float { filterable: true }, view_dimension, multisampled: false };
        let seen = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                entry(0, BindingType::Sampler(SamplerBindingType::Filtering)),
                entry(1, BindingType::Sampler(SamplerBindingType::Filtering)),
                entry(2, sampled(TextureViewDimension::D2)),
                entry(3, sampled(TextureViewDimension::D2)),
                entry(4, sampled(TextureViewDimension::D2)),
                entry(5, sampled(TextureViewDimension::D2)),
                entry(6, sampled(TextureViewDimension::D2Array)),
                entry(7, sampled(TextureViewDimension::D2Array)),
            ],
        });
        // A card that can't run the shaders is no card for this.
        let trouble = device.push_error_scope(ErrorFilter::Validation);
        let pipelines = pipelines(&device, &told_layout, &seen);
        if let Some(e) = block(trouble.pop()) {
            eprintln!("pigment: {e}");
            return None;
        }

        let sampler = |address, mipmap_filter| {
            device.create_sampler(&SamplerDescriptor {
                address_mode_u: address,
                address_mode_v: address,
                mag_filter: FilterMode::Linear,
                min_filter: FilterMode::Linear,
                mipmap_filter,
                ..Default::default()
            })
        };
        let samplers = [sampler(AddressMode::ClampToEdge, MipmapFilterMode::Nearest), sampler(AddressMode::Repeat, MipmapFilterMode::Linear)];

        let fill = |to: &Texture, mip_level, layer, side: u32, each: u32, data: &[u8]| {
            queue.write_texture(
                TexelCopyTextureInfo { texture: to, mip_level, origin: Origin3d { x: 0, y: 0, z: layer }, aspect: TextureAspect::All },
                data,
                TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(side * each), rows_per_image: Some(side) },
                Extent3d { width: side, height: side, depth_or_array_layers: 1 },
            );
        };
        let mips = GRIT.ilog2() + 1;
        let grit_texture = texture(&device, (GRIT as u32, GRIT as u32), 1, mips, PICTURE, TextureUsages::COPY_DST);
        let mut level = grit();
        for mip in 0..mips {
            let side = GRIT >> mip;
            fill(&grit_texture, mip, 0, side as u32, 4, &level);
            if side > 1 {
                level = halved(&level, side);
            }
        }
        let side = SIZE as u32;
        let shapes = texture(&device, (side, side), MARKS as u32, 1, TextureFormat::R16Float, TextureUsages::COPY_DST);
        let tints = texture(&device, (side, side), MARKS as u32, 1, TextureFormat::Rgba8UnormSrgb, TextureUsages::COPY_DST);
        for i in 0..MARKS {
            let (shape, tint) = pressed(i);
            fill(&shapes, 0, i as u32, side, 2, &shape.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>());
            fill(&tints, 0, i as u32, side, 4, &tint);
        }
        let layers = |t: &Texture| t.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() });
        let layer = || texture(&device, (TOUCH, TOUCH), 1, 1, TextureFormat::Rgba16Float, TextureUsages::RENDER_ATTACHMENT).create_view(&Default::default());
        let vertices = |size: usize| {
            device.create_buffer(&BufferDescriptor { label: None, size: size as u64, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false })
        };
        let ribbon = vertices(size_of_val(segments).max(4));
        queue.write_buffer(&ribbon, 0, cast_slice(segments));
        Some(Bed {
            pipelines,
            told,
            told_buffer,
            seen,
            samplers,
            grit: grit_texture.create_view(&Default::default()),
            shapes: layers(&shapes),
            tints: layers(&tints),
            nothing: texture(&device, (1, 1), 1, 1, PICTURE, TextureUsages::empty()).create_view(&Default::default()),
            touch: [layer(), layer()],
            fresh: true,
            segments: segments.to_vec(),
            ribbon,
            dust: vertices(DUST * size_of::<[f32; 5]>()),
            ground: ground(&device, 1.0),
            screen: screen(&device, size),
            last: None,
            device,
            queue,
        })
    }

    pub fn size(&self) -> (u32, u32) {
        self.screen.size
    }
    pub fn resize(&mut self, size: (u32, u32)) {
        if size != self.screen.size {
            self.screen = screen(&self.device, size);
        }
    }
    /// Share of full detail to spend on the ground.
    pub fn detail(&mut self, share: f64) {
        self.ground = ground(&self.device, share);
    }

    fn tell<T: Pod>(&self, frame: &mut Frame, what: &T) -> u32 {
        let at = frame.told.len();
        assert!(at < TOLD * PASSES && size_of::<T>() <= TOLD);
        frame.told.extend_from_slice(bytes_of(what));
        frame.told.resize(at + TOLD, 0);
        at as u32
    }

    /// Runs one pass over `to`, seeing `from`.
    #[allow(clippy::too_many_arguments)]
    fn pass(&self, frame: &mut Frame, pipeline: &RenderPipeline, to: &[&TextureView], clear: Option<Color>, depth: Option<&TextureView>, from: &[&TextureView], told: u32, draw: impl FnOnce(&mut RenderPass<'_>)) {
        let seen = |i: usize| BindingResource::TextureView(from.get(i).copied().unwrap_or(&self.nothing));
        let group = self.device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &self.seen,
            entries: &[
                BindGroupEntry { binding: 0, resource: BindingResource::Sampler(&self.samplers[0]) },
                BindGroupEntry { binding: 1, resource: BindingResource::Sampler(&self.samplers[1]) },
                BindGroupEntry { binding: 2, resource: seen(0) },
                BindGroupEntry { binding: 3, resource: seen(1) },
                BindGroupEntry { binding: 4, resource: seen(2) },
                BindGroupEntry { binding: 5, resource: seen(3) },
                BindGroupEntry { binding: 6, resource: BindingResource::TextureView(&self.shapes) },
                BindGroupEntry { binding: 7, resource: BindingResource::TextureView(&self.tints) },
            ],
        });
        let load = clear.map_or(LoadOp::Load, LoadOp::Clear);
        let to: Vec<_> = to
            .iter()
            .map(|view| Some(RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: Operations { load, store: StoreOp::Store } }))
            .collect();
        let mut pass = frame.encoder.begin_render_pass(&RenderPassDescriptor {
            color_attachments: &to,
            depth_stencil_attachment: depth.map(|view| RenderPassDepthStencilAttachment {
                view,
                depth_ops: Some(Operations { load: LoadOp::Clear(1.0), store: StoreOp::Discard }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &self.told, &[told]);
        pass.set_bind_group(1, &group, &[]);
        draw(&mut pass);
    }

    /// Draws a picture and reads it back: red, green, blue, and alpha, from the top. Nothing once the card is gone.
    pub fn draw(&mut self, p: &Shot) -> Option<Vec<u8>> {
        let mut frame = Frame { encoder: self.device.create_command_encoder(&Default::default()), told: vec![] };
        let f = &mut frame;
        let aim = Aim::new(&p.camera, screen_size(self.screen.size), screen_size(self.ground.size));
        let win = v4(aim.win);
        let full = |pass: &mut RenderPass<'_>| pass.draw(0..3, 0..1);
        if std::mem::take(&mut self.fresh) {
            for view in &self.touch {
                let to = [Some(RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store: StoreOp::Store } })];
                drop(f.encoder.begin_render_pass(&RenderPassDescriptor { color_attachments: &to, ..Default::default() }));
            }
        }

        // The powder: fingers plough it, and it slowly closes again.
        if let Some(heal) = p.heal {
            let none = Stroke { line: [0.0; 4], radius: 1.0, depth: 0.0 };
            let steps: Vec<_> = if p.strokes.is_empty() { vec![(none, 0.0)] } else { p.strokes.iter().map(|s| (*s, 1.0)).collect() };
            for (stroke, on) in steps {
                let told = ToldTouch {
                    centre: aim.centre.map(|v| v as f32),
                    last: self.last.unwrap_or(aim.centre).map(|v| v as f32),
                    stroke: v4(stroke.line),
                    brush: [stroke.radius as f32, stroke.depth as f32, on],
                    span: SPAN,
                    texel: SPAN / TOUCH as f32,
                    heal: heal as f32,
                    ..Default::default()
                };
                let told = self.tell(f, &told);
                self.pass(f, &self.pipelines.touch, &[&self.touch[1]], None, None, &[&self.touch[0]], told, full);
                self.touch.swap(0, 1);
                self.last = Some(aim.centre);
            }
        }

        // 1. thread
        let [wx, wy, ww, wh] = win;
        let near = |s: &&[f32; 6]| s[0] > wx - 0.6 && s[0] < wx + ww + 0.6 && s[1] > wy - 0.6 && s[1] < wy + wh + 0.6;
        let ploughed = self.segments.partition_point(|s| f64::from(s[4]) < p.head);
        let all = &self.segments[..ploughed];
        let from = all.iter().position(|s| near(&s)).unwrap_or(0) as u32;
        let to = all.iter().rposition(|s| near(&s)).map_or(0, |i| i as u32 + 1);
        let told = self.tell(f, &ToldPath { win, head: p.head as f32, reach: REACH, ..Default::default() });
        let far = Color { r: f64::from(REACH), g: 0.0, b: 0.0, a: 1.0 };
        self.pass(f, &self.pipelines.path, &[&self.ground.path], Some(far), Some(&self.ground.depth), &[], told, |pass| {
            if to > from {
                pass.set_vertex_buffer(0, self.ribbon.slice(..));
                pass.draw(0..4, from..to);
            }
        });

        // 2. ground
        let mut logos: Vec<_> = p
            .logos
            .iter()
            .filter(|l| {
                let (x, y, out) = (l.x as f32, l.y as f32, l.half as f32 + 7.0);
                l.rise > 0.001 && x + out > wx && x - out < wx + ww && y + out > wy && y - out < wy + wh
            })
            .collect();
        logos.sort_by(|a, b| (a.y - aim.centre[1]).abs().total_cmp(&(b.y - aim.centre[1]).abs()));
        let mut told = ToldGround { win, base: KLEIN, span: SPAN, reach: REACH, logos: logos.len() as i32, tiles: p.tile.is_some().into(), ..Default::default() };
        for (i, l) in logos.iter().enumerate() {
            told.logo[i] = v4([l.x, l.y, l.half, l.rise]);
            told.logo_b[i] = v4([l.layer as f64, l.colour, l.high, 0.0]);
        }
        let tile = p.tile.map_or([0.0; 4], |t| v4([t.at[0], t.at[1], t.at[2], t.size]));
        told.tile = tile;
        told.rake = v4(p.rake);
        (told.wave, told.modes, told.still) = p.wave.map_or(([0.0, 0.0, 0.0, 1.0], [1.0, 2.0, 1.0, 2.0], [0.0, 1.0, 1.0, 0.0]), |w| {
            (v4([w.x, w.y, w.high, w.reach]), v4(w.figure), v4([w.morph, w.still[0], w.still[1], w.still[2]]))
        });
        told.shock = v4(p.shock.unwrap_or_default());
        let told = self.tell(f, &told);
        let g = &self.ground;
        self.pass(f, &self.pipelines.compose, &[&g.height, &g.colour], None, None, &[&g.path, &self.touch[0], &self.grit], told, full);

        // 3. light
        let told = self.tell(f, &ToldLamp { win, sun: v3(p.sun), _pad: 0.0 });
        self.pass(f, &self.pipelines.light, &[&g.lit], None, None, &[&g.height], told, full);

        // 4. view
        let told = ToldView {
            win,
            lens: wide(aim.lens),
            turn: p.tile.map(|t| wide(t.turn)).unwrap_or_default(),
            tile,
            face: p.tile.map_or([0.0; 4], |t| v4([t.look[0], t.look[1], t.lid, 0.0])),
            sun: v3(p.sun),
            pixel: aim.pixel as f32,
            eye: v3(aim.eye),
            fade: p.fade as f32,
            pool: v3(p.pool),
            tiles: p.tile.is_some().into(),
        };
        let told = self.tell(f, &told);
        let screen = &self.screen;
        self.pass(f, &self.pipelines.view, &[&screen.view], None, None, &[&g.height, &g.colour, &g.lit, &self.grit], told, full);

        // In the air.
        let (w, h) = (screen.size.0 as f32, screen.size.1 as f32);
        let mut air = ToldAir {
            eye: v3(aim.eye),
            height: h,
            right: v3(aim.right),
            up: v3(aim.up),
            ahead: v3(aim.ahead),
            lens: v4(aim.view),
            sun: v3(p.sun),
            width: w,
            ..Default::default()
        };
        if let Some(grains) = &p.grains {
            (air.centre, air.time, air.form) = (v3(grains.centre), grains.time as f32, grains.form as f32);
            (air.burst, air.light) = (grains.burst as f32, grains.light as f32);
            let told = self.tell(f, &air);
            self.pass(f, &self.pipelines.grains, &[&screen.view], None, None, &[], told, |pass| pass.draw(0..4, 0..GRAINS));
        }
        if !p.dust.is_empty() {
            self.queue.write_buffer(&self.dust, 0, cast_slice(&p.dust));
            let told = self.tell(f, &air);
            self.pass(f, &self.pipelines.dust, &[&screen.view], None, None, &[], told, |pass| {
                pass.set_vertex_buffer(0, self.dust.slice(..));
                pass.draw(0..4, 0..p.dust.len() as u32);
            });
        }
        if let Some(light) = &p.light {
            let [picture, spare, rayed] = &screen.small;
            let (sw, sh) = quarter(screen.size);
            let (sw, sh) = (sw as f32, sh as f32);
            let mut glow = ToldGlow { point: light.point.map(|v| v as f32), time: light.time as f32, aspect: w / h, ..Default::default() };
            let told = self.tell(f, &glow);
            self.pass(f, &self.pipelines.copy, &[picture], None, None, &[&screen.view], told, full);
            for (reach, least) in [(1.0, 0.32), (3.0, -1.0)] {
                for (from, to, by, least) in [(picture, spare, [reach / sw, 0.0], least), (spare, picture, [0.0, reach / sh], -1.0)] {
                    (glow.by, glow.least) = (by, least);
                    let told = self.tell(f, &glow);
                    self.pass(f, &self.pipelines.blur, &[to], None, None, &[from], told, full);
                }
            }
            let rays = light.rays > 0.003;
            if rays {
                let told = self.tell(f, &glow);
                self.pass(f, &self.pipelines.rays, &[rayed], None, None, &[picture], told, full);
            }
            glow.amount = v4([light.bloom, if rays { light.rays } else { 0.0 }, light.beams, light.flash]);
            let told = self.tell(f, &glow);
            self.pass(f, &self.pipelines.join, &[&screen.view], None, None, &[picture, rayed], told, full);
        }

        let row = (screen.size.0 * 4).next_multiple_of(ROW);
        frame.encoder.copy_texture_to_buffer(
            screen.picture.as_image_copy(),
            TexelCopyBufferInfo { buffer: &screen.back, layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None } },
            screen.picture.size(),
        );
        self.queue.write_buffer(&self.told_buffer, 0, &frame.told);
        self.queue.submit([frame.encoder.finish()]);
        self.read(row as usize)
    }

    fn read(&self, row: usize) -> Option<Vec<u8>> {
        let back = self.screen.back.slice(..);
        let (tell, told) = mpsc::channel();
        back.map_async(MapMode::Read, move |done| _ = tell.send(done.is_ok()));
        self.device.poll(PollType::wait_indefinitely()).ok()?;
        if !told.recv().ok()? {
            return None;
        }
        let (w, h) = self.screen.size;
        let mut out = Vec::with_capacity((w * h * 4) as usize);
        {
            let all = back.get_mapped_range().ok()?;
            // It was drawn upside down.
            for line in all.chunks_exact(row).rev() {
                out.extend_from_slice(&line[..w as usize * 4]);
            }
        }
        self.screen.back.unmap();
        Some(out)
    }
}

/// Waits for something wgpu answers at once outside of a browser.
fn block<T>(answer: impl Future<Output = T>) -> T {
    let mut answer = std::pin::pin!(answer);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    loop {
        if let std::task::Poll::Ready(done) = answer.as_mut().poll(&mut cx) {
            return done;
        }
        std::thread::yield_now();
    }
}

fn screen_size((w, h): (u32, u32)) -> (f64, f64) {
    (f64::from(w), f64::from(h))
}
fn quarter((w, h): (u32, u32)) -> (u32, u32) {
    ((w >> 2).max(1), (h >> 2).max(1))
}

fn ground(device: &Device, share: f64) -> Ground {
    let size = ((GROUND.0 * share).round() as u32, (GROUND.1 * share).round() as u32);
    let make = |format| texture(device, size, 1, 1, format, TextureUsages::RENDER_ATTACHMENT).create_view(&Default::default());
    Ground {
        size,
        path: make(TextureFormat::Rg16Float),
        depth: make(TextureFormat::Depth24Plus),
        height: make(TextureFormat::R16Float),
        colour: make(PICTURE),
        lit: make(PICTURE),
    }
}

fn screen(device: &Device, size: (u32, u32)) -> Screen {
    let picture = texture(device, size, 1, 1, PICTURE, TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC);
    let small = || texture(device, quarter(size), 1, 1, PICTURE, TextureUsages::RENDER_ATTACHMENT).create_view(&Default::default());
    Screen {
        size,
        view: picture.create_view(&Default::default()),
        picture,
        small: [small(), small(), small()],
        back: device.create_buffer(&BufferDescriptor {
            label: None,
            size: u64::from((size.0 * 4).next_multiple_of(ROW)) * u64::from(size.1),
            usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        }),
    }
}

fn pipelines(device: &Device, told: &BindGroupLayout, seen: &BindGroupLayout) -> Pipelines {
    let module = device.create_shader_module(ShaderModuleDescriptor { label: Some("pigment"), source: ShaderSource::Wgsl(Cow::Borrowed(include_str!("shaders.wgsl"))) });
    #[cfg(debug_assertions)]
    for m in block(module.get_compilation_info()).messages {
        eprintln!("pigment: {m:?}");
    }
    let layout = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(told), Some(seen)], ..Default::default() });
    let make = |vertex: &str, fragment: &str, to: &[(TextureFormat, Option<BlendComponent>)], each: &[VertexAttribute], stride: u64, depth: bool| {
        let to: Vec<_> = to
            .iter()
            .map(|(format, blend)| {
                Some(ColorTargetState {
                    format: *format,
                    blend: blend.map(|color| BlendState { color, alpha: BlendComponent::REPLACE }),
                    // The picture has no alpha to speak of: what is blended leaves it at one.
                    write_mask: if blend.is_some() { ColorWrites::COLOR } else { ColorWrites::ALL },
                })
            })
            .collect();
        let buffers = [Some(VertexBufferLayout { array_stride: stride, step_mode: VertexStepMode::Instance, attributes: each })];
        device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(fragment),
            layout: Some(&layout),
            vertex: VertexState { module: &module, entry_point: Some(vertex), compilation_options: Default::default(), buffers: if each.is_empty() { &[] } else { &buffers } },
            primitive: PrimitiveState { topology: if vertex == "quad" { PrimitiveTopology::TriangleList } else { PrimitiveTopology::TriangleStrip }, ..Default::default() },
            depth_stencil: depth.then(|| DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: Some(true),
                depth_compare: Some(CompareFunction::Less),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            fragment: Some(FragmentState { module: &module, entry_point: Some(fragment), compilation_options: Default::default(), targets: &to }),
            multiview_mask: None,
            cache: None,
        })
    };
    let over = Some(BlendComponent { src_factor: BlendFactor::One, dst_factor: BlendFactor::OneMinusSrcAlpha, operation: BlendOperation::Add });
    let add = Some(BlendComponent { src_factor: BlendFactor::One, dst_factor: BlendFactor::One, operation: BlendOperation::Add });
    let flat = |fragment: &str, to: TextureFormat| make("quad", fragment, &[(to, None)], &[], 0, false);
    Pipelines {
        path: make("path_v", "path_f", &[(TextureFormat::Rg16Float, None)], &vertex_attr_array![0 => Float32x4, 1 => Float32x2], 24, true),
        touch: flat("touch_f", TextureFormat::Rgba16Float),
        compose: make("quad", "compose_f", &[(TextureFormat::R16Float, None), (PICTURE, None)], &[], 0, false),
        light: flat("light_f", PICTURE),
        view: flat("view_f", PICTURE),
        dust: make("dust_v", "dust_f", &[(PICTURE, over)], &vertex_attr_array![0 => Float32x3, 1 => Float32x2], 20, false),
        grains: make("grains_v", "grains_f", &[(PICTURE, over)], &[], 0, false),
        copy: flat("copy_f", PICTURE),
        blur: flat("blur_f", PICTURE),
        rays: flat("rays_f", PICTURE),
        join: make("quad", "join_f", &[(PICTURE, add)], &[], 0, false),
    }
}
