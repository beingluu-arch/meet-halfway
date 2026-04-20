(function () {
  "use strict";

  // ============ 状态 ============
  let scene = "mall"; // mall | eat | play
  let travelMode = "driving"; // driving | transit
  let map, markerA, markerB;
  let resultMarkers = [];
  let routePolylines = [];

  // ============ 初始化地图 ============
  function initMap() {
    map = new AMap.Map("mapContainer", {
      zoom: 12,
      center: [116.397428, 39.90923], // 默认北京
      resizeEnable: true,
    });
  }

  // ============ 地理编码 ============
  function geocode(address) {
    return new Promise((resolve, reject) => {
      const geocoder = new AMap.Geocoder();
      geocoder.getLocation(address, (status, result) => {
        if (status === "complete" && result.geocodes && result.geocodes.length > 0) {
          const loc = result.geocodes[0].location;
          resolve([loc.lng, loc.lat]);
        } else {
          reject(new Error("无法识别地址: " + address));
        }
      });
    });
  }

  // ============ POI 搜索 ============
  function getTypeCode() {
    if (scene === "mall") return "060101";
    if (scene === "play") {
      const playType = document.getElementById("playSelect").value;
      return playType || "110101|080300|080000|080500|081200";
    }
    const cuisine = document.getElementById("cuisineSelect").value;
    return cuisine || "050000";
  }

  function searchPOISingle(center, typeCode, radius, keyword) {
    return new Promise((resolve) => {
      const opts = {
        type: typeCode,
        pageSize: 50,
        pageIndex: 1,
        extensions: "all",
      };
      const ps = new AMap.PlaceSearch(opts);
      ps.searchNearBy(keyword || "", center, radius, (status, result) => {
        if (status === "complete" && result.poiList) {
          resolve(result.poiList.pois);
        } else {
          resolve([]);
        }
      });
    });
  }

  async function searchPOI(coordA, coordB) {
    const typeCode = getTypeCode();
    const isMall = scene === "mall";
    const radius = isMall ? 15000 : 12000;
    const points = [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9];

    const searches = [];
    for (const ratio of points) {
      const lng = coordA[0] + (coordB[0] - coordA[0]) * ratio;
      const lat = coordA[1] + (coordB[1] - coordA[1]) * ratio;
      searches.push(searchPOISingle([lng, lat], typeCode, radius, ""));
      if (isMall) {
        // 用多个关键词搜索确保覆盖
        searches.push(searchPOISingle([lng, lat], "060101", radius, "广场"));
        searches.push(searchPOISingle([lng, lat], "060101", radius, "购物中心"));
      }
    }

    const results = await Promise.all(searches);
    const seen = new Set();
    const merged = [];

    // 商场名称关键词白名单，过滤掉不是真正商场的结果
    const mallKeywords = ["广场", "中心", "城", "汇", "天地", "港", "荟", "里", "坊", "百货", "MALL", "Mall", "mall", "购物", "万达", "银泰", "印象", "世纪", "龙之梦", "大悦", "万象", "来福士", "恒隆", "太古", "环球", "凯德", "爱琴海", "吾悦", "宝龙", "新世界"];

    for (const pois of results) {
      for (const poi of pois) {
        const key = poi.id || (poi.name + poi.location.lng);
        if (seen.has(key)) continue;

        // 商场模式：名称必须包含商场相关关键词
        if (isMall) {
          const nameMatch = mallKeywords.some((kw) => poi.name.includes(kw));
          if (!nameMatch) continue;
        }

        // 去除名称高度相似的地点
        const coreName = poi.name.replace(/[（(].+[）)]$/, "")
          .replace(/(南座|北座|东座|西座|南区|北区|东区|西区|A座|B座|C座|一期|二期|三期|店|馆)$/, "");
        let duplicate = false;
        for (const existing of merged) {
          const existCore = existing.name.replace(/[（(].+[）)]$/, "")
            .replace(/(南座|北座|东座|西座|南区|北区|东区|西区|A座|B座|C座|一期|二期|三期|店|馆)$/, "");
          if (coreName.length >= 3 && coreName === existCore) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) continue;

        seen.add(key);
        merged.push(poi);
      }
    }

    // 按直线距离均衡度预排序，避免结果偏向某一端
    merged.sort((a, b) => {
      const distA_a = Math.hypot(a.location.lng - coordA[0], a.location.lat - coordA[1]);
      const distA_b = Math.hypot(a.location.lng - coordB[0], a.location.lat - coordB[1]);
      const distB_a = Math.hypot(b.location.lng - coordA[0], b.location.lat - coordA[1]);
      const distB_b = Math.hypot(b.location.lng - coordB[0], b.location.lat - coordB[1]);
      return Math.abs(distA_a - distA_b) - Math.abs(distB_a - distB_b);
    });

    return merged;
  }

  // ============ 路线规划（获取时间） ============
  function getDrivingTime(origin, dest) {
    return new Promise((resolve) => {
      const driving = new AMap.Driving({ policy: AMap.DrivingPolicy.LEAST_TIME });
      driving.search(
        new AMap.LngLat(origin[0], origin[1]),
        new AMap.LngLat(dest[0], dest[1]),
        (status, result) => {
          if (status === "complete" && result.routes && result.routes.length > 0) {
            resolve(result.routes[0].time); // 秒
          } else {
            resolve(null);
          }
        }
      );
    });
  }

  function getTransitTime(origin, dest) {
    return new Promise((resolve) => {
      const transfer = new AMap.Transfer({
        city: "全国",
        policy: AMap.TransferPolicy.LEAST_TIME,
      });
      transfer.search(
        new AMap.LngLat(origin[0], origin[1]),
        new AMap.LngLat(dest[0], dest[1]),
        (status, result) => {
          if (status === "complete" && result.plans && result.plans.length > 0) {
            resolve(result.plans[0].time); // 秒
          } else {
            resolve(null);
          }
        }
      );
    });
  }

  function getTravelTime(origin, dest) {
    if (travelMode === "driving") {
      return getDrivingTime(origin, dest);
    }
    return getTransitTime(origin, dest);
  }

  // ============ 格式化时间 ============
  function formatTime(seconds) {
    if (seconds == null) return "—";
    const m = Math.round(seconds / 60);
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return h + " 小时 " + (rm > 0 ? rm + " 分钟" : "");
  }

  // ============ 清除地图覆盖物 ============
  function clearResults() {
    resultMarkers.forEach((m) => map.remove(m));
    resultMarkers = [];
    routePolylines.forEach((p) => map.remove(p));
    routePolylines = [];
  }

  // ============ 主流程 ============
  async function doSearch() {
    const addrA = document.getElementById("addrA").value.trim();
    const addrB = document.getElementById("addrB").value.trim();

    if (!addrA || !addrB) {
      alert("请输入两个地址");
      return;
    }

    const searchBtn = document.getElementById("searchBtn");
    const loading = document.getElementById("loading");
    const resultsDiv = document.getElementById("results");

    searchBtn.disabled = true;
    loading.classList.remove("hidden");
    resultsDiv.classList.add("hidden");
    clearResults();

    try {
      // 1. 地理编码
      const [coordA, coordB] = await Promise.all([geocode(addrA), geocode(addrB)]);

      // 标记两个地址（使用自定义彩色圆点图标）
      if (markerA) map.remove(markerA);
      if (markerB) map.remove(markerB);

      function makeMarkerContent(label, color) {
        return '<div style="width:32px;height:32px;border-radius:50%;background:' + color +
          ';color:#fff;display:flex;align-items:center;justify-content:center;font-weight:bold;' +
          'font-size:14px;box-shadow:0 2px 6px rgba(0,0,0,0.3);border:2px solid #fff;">' + label + '</div>';
      }

      markerA = new AMap.Marker({
        position: coordA,
        content: makeMarkerContent("A", "#e74c3c"),
        offset: new AMap.Pixel(-16, -16),
      });
      markerB = new AMap.Marker({
        position: coordB,
        content: makeMarkerContent("B", "#2ecc71"),
        offset: new AMap.Pixel(-16, -16),
      });
      map.add([markerA, markerB]);

      // 2. 计算中点
      const midLng = (coordA[0] + coordB[0]) / 2;
      const midLat = (coordA[1] + coordB[1]) / 2;

      // 视野适配
      map.setFitView([markerA, markerB], false, [60, 60, 60, 60]);

      // 3. 搜索 POI（在 A-B 连线多个点搜索）
      const pois = await searchPOI(coordA, coordB);

      if (pois.length === 0) {
        alert("未找到合适的地点，请尝试调整地址或场景");
        return;
      }

      // 4. 计算出行时间（取前 30 个）
      const candidates = pois.slice(0, 30);
      const results = [];

      for (const poi of candidates) {
        const poiCoord = [poi.location.lng, poi.location.lat];
        const [timeA, timeB] = await Promise.all([
          getTravelTime(coordA, poiCoord),
          getTravelTime(coordB, poiCoord),
        ]);

        // 尝试多种方式获取评分
        let rating = null;
        if (poi.biz_ext && poi.biz_ext.rating && poi.biz_ext.rating !== "0") {
          rating = poi.biz_ext.rating;
        } else if (poi.biz_ext && poi.biz_ext.overall_rating && poi.biz_ext.overall_rating !== "0") {
          rating = poi.biz_ext.overall_rating;
        }

        // 获取所属区域/商圈
        const district = (poi.adname || "") + (poi.business && poi.business.business_area ? " " + poi.business.business_area : "");
        const pname = poi.pname || "";
        const cityname = poi.cityname || "";
        const areaText = poi.adname || cityname;

        if (timeA != null && timeB != null) {
          results.push({
            name: poi.name,
            address: poi.address || "",
            type: poi.type || "",
            rating: rating,
            area: areaText,
            coord: poiCoord,
            timeA,
            timeB,
            diff: Math.abs(timeA - timeB),
          });
        }
      }

      // 排序：先按时间差从小到大，时间差接近时按总耗时短的优先
      results.sort((a, b) => {
        const diffDelta = a.diff - b.diff;
        if (Math.abs(diffDelta) > 120) return diffDelta; // 差距超过2分钟按时间差排
        return (a.timeA + a.timeB) - (b.timeA + b.timeB); // 否则总时间短的优先
      });

      // 5. 渲染结果
      renderResults(results, coordA, coordB);
    } catch (err) {
      alert(err.message || "搜索出错，请检查输入");
      console.error(err);
    } finally {
      searchBtn.disabled = false;
      loading.classList.add("hidden");
    }
  }

  // ============ 渲染结果 ============
  function renderResults(results, coordA, coordB) {
    const resultsDiv = document.getElementById("results");
    const listDiv = document.getElementById("resultList");
    listDiv.innerHTML = "";

    if (results.length === 0) {
      listDiv.innerHTML = '<p style="color:#999;font-size:14px;">未找到合适的地点</p>';
      resultsDiv.classList.remove("hidden");
      return;
    }

    results.forEach((r, idx) => {
      // 地图标记（彩色气泡）
      const markerContent = '<div style="width:28px;height:28px;border-radius:50%;background:#4a90d9;' +
        'color:#fff;display:flex;align-items:center;justify-content:center;font-weight:bold;' +
        'font-size:12px;box-shadow:0 2px 6px rgba(0,0,0,0.25);border:2px solid #fff;">' +
        (idx + 1) + '</div>';
      const marker = new AMap.Marker({
        position: r.coord,
        content: markerContent,
        offset: new AMap.Pixel(-14, -14),
      });
      map.add(marker);
      resultMarkers.push(marker);

      // 卡片
      const ratingHtml = r.rating
        ? '<span class="rating">&#9733; ' + r.rating + '</span>'
        : '';
      const areaHtml = r.area
        ? '<span class="area-tag">' + escapeHtml(r.area) + '</span>'
        : '';
      const dpUrl = "https://m.dianping.com/search/keyword?keyword=" + encodeURIComponent(r.name);
      const card = document.createElement("div");
      card.className = "result-card";
      card.innerHTML =
        (idx === 0 ? '<span class="tag tag-best">最均衡</span>' : "") +
        '<div class="name-row">' +
        '<div class="name">' + (idx + 1) + ". " + escapeHtml(r.name) + "</div>" +
        ratingHtml +
        areaHtml +
        "</div>" +
        '<div class="address">' + escapeHtml(r.address) + "</div>" +
        '<div class="times">' +
        '<span class="time-a">A: ' + formatTime(r.timeA) + "</span>" +
        '<span class="time-b">B: ' + formatTime(r.timeB) + "</span>" +
        '<span class="time-diff">差 ' + formatTime(r.diff) + "</span>" +
        "</div>" +
        '<a class="dp-link" href="' + dpUrl + '" target="_blank" onclick="event.stopPropagation()">在大众点评中查看 &rarr;</a>';

      card.addEventListener("click", () => {
        document.querySelectorAll(".result-card").forEach((c) => c.classList.remove("active"));
        card.classList.add("active");
        map.setCenter(r.coord);
        map.setZoom(15);

        // 绘制两条路线
        drawRoutes(coordA, coordB, r.coord);
      });

      listDiv.appendChild(card);
    });

    resultsDiv.classList.remove("hidden");
    map.setFitView(null, false, [60, 60, 60, 60]);
  }

  // ============ 绘制路线 ============
  function drawRoutes(coordA, coordB, poiCoord) {
    routePolylines.forEach((p) => map.remove(p));
    routePolylines = [];

    if (travelMode === "driving") {
      drawDrivingRoute(coordA, poiCoord, "#e74c3c");
      drawDrivingRoute(coordB, poiCoord, "#2ecc71");
    } else {
      drawTransitRoute(coordA, poiCoord, "#e74c3c");
      drawTransitRoute(coordB, poiCoord, "#2ecc71");
    }
  }

  function drawDrivingRoute(origin, dest, color) {
    const driving = new AMap.Driving({
      policy: AMap.DrivingPolicy.LEAST_TIME,
      hideMarkers: true,
    });
    driving.search(
      new AMap.LngLat(origin[0], origin[1]),
      new AMap.LngLat(dest[0], dest[1]),
      (status, result) => {
        if (status === "complete" && result.routes && result.routes.length > 0) {
          const path = result.routes[0].steps.reduce((arr, step) => arr.concat(step.path), []);
          const polyline = new AMap.Polyline({
            path,
            strokeColor: color,
            strokeWeight: 5,
            strokeOpacity: 0.7,
          });
          map.add(polyline);
          routePolylines.push(polyline);
        }
      }
    );
  }

  function drawTransitRoute(origin, dest, color) {
    const transfer = new AMap.Transfer({
      city: "全国",
      policy: AMap.TransferPolicy.LEAST_TIME,
      hideMarkers: true,
    });
    transfer.search(
      new AMap.LngLat(origin[0], origin[1]),
      new AMap.LngLat(dest[0], dest[1]),
      (status, result) => {
        if (status === "complete" && result.plans && result.plans.length > 0) {
          const plan = result.plans[0];
          const path = plan.path || [];
          if (path.length > 0) {
            const polyline = new AMap.Polyline({
              path,
              strokeColor: color,
              strokeWeight: 5,
              strokeOpacity: 0.7,
            });
            map.add(polyline);
            routePolylines.push(polyline);
          }
        }
      }
    );
  }

  // ============ 工具函数 ============
  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // ============ 事件绑定 ============
  document.addEventListener("DOMContentLoaded", () => {
    initMap();

    // 场景切换
    document.querySelectorAll(".scene-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".scene-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        scene = btn.dataset.scene;
        // 显示/隐藏对应筛选
        const cuisineGroup = document.getElementById("cuisineGroup");
        const playGroup = document.getElementById("playGroup");
        cuisineGroup.classList.toggle("hidden", scene !== "eat");
        playGroup.classList.toggle("hidden", scene !== "play");
      });
    });

    // 出行方式切换
    document.querySelectorAll(".travel-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".travel-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        travelMode = btn.dataset.mode;
      });
    });

    // 搜索
    document.getElementById("searchBtn").addEventListener("click", doSearch);

    // 回车触发搜索
    document.getElementById("addrB").addEventListener("keydown", (e) => {
      if (e.key === "Enter") doSearch();
    });
  });
})();
