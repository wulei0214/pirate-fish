// 水体在原有单次海面绘制里完成。距离均为世界格，坐标与船及岸线共用。
export const oceanShading = /* glsl */`
  uniform sampler2D coastMap;
  uniform float coastTexel, acceleration;
  uniform vec4 wakeBounds;
  uniform int trailLength;

  // 近岸只取最近岛的一行。其余岛的浅水带不相交，远洋无需做极角查表。
  float shoreDistance(vec2 p) {
    float nearest = 1e8;
    vec2 offset = vec2(0.);
    float row = 0.;
    for (int i = 0; i < 4; i++) {
      vec2 delta = p - shore[i].xy;
      float r2 = dot(delta, delta);
      if (r2 < nearest) { nearest = r2; offset = delta; row = shore[i].z; }
    }
    if (nearest > 4096.) return 40.;
    float az = atan(offset.y, offset.x + 1e-6) / 6.2831853;
    vec2 rg = texture2D(coastMap, vec2(az + .5 * coastTexel, row)).rg;
    return sqrt(nearest) - dot(rg, vec2(255. / 4., 255. / 1024.));
  }

  float surfLine(float gap, float swell, float energy, vec4 grain) {
    if (gap < -.3 || gap > 7.4) return 0.;
    // 两道不同相位的卷浪沿浅滩推进，最内侧的薄白沫留在湿沙边缘。
    float phase = time * 1.65 + swell * 2.2 + grain.r * 3.;
    float lip = .23 + .14 * sin(phase) + .25 * grain.g;
    float sheet = 1. - smoothstep(.07, .48, abs(gap - lip));
    float wash = gap + .38 * grain.b + .42 * swell;
    float front = .5 + .5 * cos(wash * 2.5 + phase);
    float breaking = smoothstep(.72, .99, front) * smoothstep(.32, .66, grain.r * .64 + grain.g * .36);
    float foam = sheet * (.42 + .46 * grain.g) + breaking * (.53 + energy * .35);
    return foam * (1. - smoothstep(1.2, 5.4 + energy * 2., gap));
  }

  // 远近两种节奏：大浪提供坡面，高频只在近处的浪脊形成短而连贯的线。
  vec3 shadeOcean(vec2 p, vec3 surface, float waveScale, float coast, float shadow, vec4 grain, out float foam) {
    vec2 delta = p - boat;
    vec2 across = vec2(windDir.y, -windDir.x);
    vec2 windUV = vec2(dot(p,across), dot(p,windDir));
    float depth = -dot(delta, normalize(viewDir.xz));
    float farView = smoothstep(-26., 57., depth);
    float energy = clamp(wave / 4.6, 0., 1.);
    float detail = (1. - .72 * farView) * (1. - .36 * smoothstep(25., 76., length(delta)));
    vec4 ripple = texture2D(detailTex, (windUV - vec2(0.,time * 1.3)) / vec2(42., 10.));
    float phase = windUV.y * 1.66 - time * 2.15 + grain.r * 4. + surface.x * 2.;
    float secondary = .5 + .5 * sin(phase + ripple.x * 2.);
    float ridge = smoothstep(.68, .98, secondary) * smoothstep(.28, .7, grain.b);
    vec2 slope = surface.yz * 1.55 + windDir * (cos(phase) * .047 + (ripple.y - .5) * .43) * detail;
    vec3 normal = normalize(vec3(-slope.x, 1., -slope.y));
    float face = max(dot(normal, sunDir), 0.);
    float lift = surface.x / waveScale;
    float crest = smoothstep(-.18, .43, lift + (grain.r - .5) * .15);
    float crestLine = smoothstep(.23, .47, lift + .14 * (grain.b - .5));
    float valley = 1. - smoothstep(-.46, .06, lift);

    // 从背阴深蓝、受光青蓝到透亮峰顶。近景保留纹理，向画面纵深逐渐降低反差。
    vec3 water = deepColor * (1. - (.3 + .18 * energy) * valley);
    water += (vec3(.003, .077, .096) * crest + vec3(.003, .047, .052) * crestLine) * (1. - .33 * farView);
    water *= .79 + .31 * face + (.11 + energy * .09) * (grain.r - .5);
    water += vec3(.007, .062, .076) * ridge * detail * (.42 + .58 * crest);
    float fresnel = 1. - clamp(dot(normal, viewDir), 0., 1.);
    water = mix(water, skyTint, .018 + .12 * farView * farView + .18 * fresnel * fresnel);
    water *= 1. - .085 * (1. - farView);
    float shelf = 1. - smoothstep(2., 20., coast + (grain.r - .5) * 3.);
    float lagoon = 1. - smoothstep(.1, 7.8, coast + (grain.b - .5) * 1.2);
    vec3 sandWater = mix(shallowColor, vec3(.42,.82,.62), lagoon * .78);
    // 沙岸内侧只有环礁中央的凹地会露水：由岸边淡青逐渐过渡到池心碧绿。
    sandWater = mix(sandWater, vec3(.018,.405,.365), 1. - smoothstep(-18.,-9.,coast));
    water = mix(water, sandWater * (.82 + .25 * grain.r + .07 * ridge), shelf * .91);
    water *= (.58 + .42 * shadow) * (1. - .32 * energy);

    // 正交视图中的太阳路径由方位和镜头共同确定，近端渐隐，不做全海面点状高光。
    vec2 toSun = vec2(-sunSide.y, sunSide.x);
    float along = dot(delta, toSun);
    float width = mix(11., 6.2, warmth) + .10 * max(0., along);
    float lateral = dot(delta, sunSide) + (grain.r-.5)*2.8 + surface.x*1.6;
    float path = exp(-lateral*lateral/(width*width)) * smoothstep(-27., 23., along);
    float sunlit = clamp(dot(normal, normalize(sunDir + viewDir)), 0., 1.);
    float glint = pow(sunlit, mix(82., 26., warmth));
    float reflection = (.052 + .18 * glint + .18 * crestLine + .19 * ridge) * (.64 + .6 * grain.b);
    reflection *= path * (.68 + 1.9 * warmth) * (1. - .92 * storm) * shadow * (1. - .68 * shelf);
    water += mix(sunColor, duskColor, warmth * .85) * reflection;
    foam = surfLine(coast, lift, energy, grain);
    // 只有破碎的风浪峰头会翻白；雨滴走独立的天气通道。
    float caps = crestLine * smoothstep(.42, .8, grain.g + .13 * ridge);
    foam = max(foam, caps * (.045 + .72 * energy) * detail);
    return water;
  }
`;

export const wakeShading = /* glsl */`
  float bandAt(vec2 p, vec2 a, vec2 b, float radius) {
    vec2 ab = b - a;
    float u = clamp(dot(p - a, ab) / max(dot(ab, ab), .0001), 0., 1.);
    vec2 offset = p - (a + u * ab);
    return 1. - smoothstep(.06, 1., dot(offset, offset) / (radius * radius));
  }
  float wakeAt(vec2 p, vec4 grain, float thrust) {
    vec2 q = inHullFrame(p - boat, bow);
    float side = abs(q.x), along = q.y * sign(motion);
    float froth = 0.;
    if (thrust > 0. && dot(q,q) < 42.) {
      float flare = 2.52 - .51 * side - .49 * side * side + .17 * (grain.g - .5);
      float lip = (1. - smoothstep(.09, .29 + .36 * thrust, abs(along - flare))) * (1. - smoothstep(.98, 2.05, side));
      float shoulder = abs(side - (1.06 - .17 * along + .12 * (grain.b - .5)));
      float rails = (1. - smoothstep(.08, .43, shoulder)) * (1. - smoothstep(1.1, 2.2, abs(along)));
      float prop = (1. - smoothstep(.14, .66 + .42 * thrust, side)) * (1. - smoothstep(.8, 2.35, abs(along + 3.33)));
      froth = max(max(lip, .81 * rails), prop) * sqrt(thrust) * (.69 + .54 * grain.g + acceleration * .45);
    }
    // 仅在当前尾迹的包围框里求距离。三条带共用一次遍历，先按长度和开角裁剪。
    if (trailLength < 2 || any(lessThan(p, wakeBounds.xy)) || any(greaterThan(p, wakeBounds.zw))) return froth;
    vec2 waterPoint = p + (grain.gb - .5) * .56;
    for (int i = 1; i < trailLength; ++i) {
      vec4 a = trail[i-1], b = trail[i];
      // 已停过一段时间再开船，旧尾流继续衰减，但与新艉点不连线。
      if (b.w < 0. || a.z - b.z > .095) continue;
      float age = .5 * (a.z + b.z);
      float power = .5 * (abs(a.w) + b.w);
      vec4 leftRight = trailEdges[i-1], next = trailEdges[i];
      vec2 reach = max(abs(a.xy-b.xy), max(abs(leftRight.xy-a.xy),abs(next.xy-b.xy))) + abs(a.xy-b.xy) + 2.6;
      if (any(greaterThan(abs(p - a.xy), reach))) continue;
      float width = (.39 + .86 * age + .15 * power) * (.76 + .49 * grain.b);
      float arms = max(bandAt(waterPoint, leftRight.xy, next.xy, width), bandAt(waterPoint, leftRight.zw, next.zw, width));
      float center = bandAt(waterPoint, a.xy, b.xy, .66 + 1.73 * age);
      float fresh = max(0.,1. - age);
      float lace = .52 + .47 * smoothstep(.22,.71,grain.g) + .16 * (grain.a-.5);
      float aerated = bandAt(waterPoint, a.xy, b.xy, 1.38 + min(4.6 * age, 1.24));
      float churn = mix(.15, .54, smoothstep(.27,.74,grain.b)) * fresh * fresh;
      float white = max(arms * (.6 + .4 * smoothstep(0.,.1,age)), max(center * fresh * .86, aerated * churn));
      froth = max(froth, white * fresh * sqrt(power) * lace);
    }
    return froth;
  }
`;
