<?php
// Shared, read-only market snapshot for the G-Labs public scanner.
// No accounts, orders, external input, customer records or paid services.
declare(strict_types=1);

const SCAN_TTL = 900;
const SCAN_BACKOFF = 300;
const SCAN_MAX_AGE = 3600;
const SCAN_PAGES = 8;

function market_number($value) {
    if (!is_numeric($value) || !is_finite((float)$value)) return null;
    return (float)$value;
}

function market_row($raw, $start, $limit) {
    if (!is_array($raw)) return null;
    $id = $raw['id'] ?? '';
    $rank = $raw['rank'] ?? 0;
    if (!is_string($id) || !preg_match('/^[0-9]{1,20}$/D', $id)
        || !is_int($rank) || $rank <= $start || $rank > $start + $limit) return null;
    foreach (['symbol', 'name'] as $key) {
        if (!is_string($raw[$key] ?? null) || trim($raw[$key]) === '' ||
            strlen($raw[$key]) > 180 || preg_match('/[\x00-\x1F\x7F]/', $raw[$key])) return null;
    }
    $price = market_number($raw['price_usd'] ?? null);
    $cap = market_number($raw['market_cap_usd'] ?? null);
    $volume = market_number($raw['volume_24h_usd'] ?? null);
    $change = market_number($raw['percent_change_24h'] ?? null);
    if (!($price > 0 && $cap > 0) || $volume === null || $volume < 0 ||
        $change === null || $change < -100 || !is_finite($volume / $cap)) return null;
    return [
        'id'=>$id, 'rank'=>$rank, 'symbol'=>trim($raw['symbol']), 'name'=>trim($raw['name']),
        'price'=>$price, 'cap'=>$cap, 'volume'=>$volume, 'change'=>$change,
        'week'=>market_number($raw['percent_change_7d'] ?? null)
    ];
}

function market_page(int $start, int $limit) {
    $url = "https://api.coinlore.net/api/v2/tickers/?start=$start&limit=$limit";
    $ch = curl_init($url);
    if (!$ch) throw new RuntimeException('Connection unavailable');
    curl_setopt_array($ch, [
        CURLOPT_CONNECTTIMEOUT=>3, CURLOPT_TIMEOUT=>7, CURLOPT_RETURNTRANSFER=>true,
        CURLOPT_SSL_VERIFYPEER=>true, CURLOPT_SSL_VERIFYHOST=>2,
        CURLOPT_HTTPHEADER=>['Accept: application/json'], CURLOPT_ENCODING=>'',
        CURLOPT_USERAGENT=>'G-Labs-Crypto-Scanner/1.0 (+https://g-labs.software/crypto-scanner.html)'
    ]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($status !== 200 || !is_string($body) || strlen($body)>1000000)
        throw new RuntimeException("Market page unavailable ($status)");
    return json_decode($body, true, 18);
}

function market_collect(callable $get, bool $pace = true) {
    $rows = []; $stamps = []; $seen = []; $last = 0.0; $begin = microtime(true);
    for ($start=0; $start<750; $start+=100) {
        if (microtime(true)-$begin>19) throw new RuntimeException('Scan timed out');
        $delay = 1.05 - (microtime(true)-$last);
        if ($pace && $delay>0) usleep((int)ceil(1000000*$delay));
        $last = microtime(true);
        $limit = min(100,750-$start);
        $page = $get($start,$limit);
        $meta = $page['meta'] ?? [];
        $items = $page['data'] ?? [];
        if (!is_array($items) || count($items)!==$limit ||
            ($meta['start'] ?? null)!==$start || ($meta['limit'] ?? null)!==$limit)
            throw new RuntimeException('Incomplete market page');
        $stamp = $meta['synced_at'] ?? '';
        $ts = is_string($stamp) ? strtotime($stamp) : false;
        if (!$ts || gmdate('Y-m-d\TH:i:s\Z',$ts)!==$stamp || $ts>time()+60 || $ts<time()-SCAN_MAX_AGE)
            throw new RuntimeException('Invalid provider timestamp');
        $stamps[]=$ts;
        foreach ($items as $item) {
            $row = market_row($item,$start,$limit);
            // Market ranks may shift between pages. Do not count the same coin twice.
            if (!$row || isset($seen[$row['id']])) continue;
            $seen[$row['id']]=true;
            $rows[]=$row;
        }
    }
    if (count($rows)<675 || max($stamps)-min($stamps)>900) throw new RuntimeException('Insufficient synchronized coverage');
    return ['collected'=>time(),'oldest'=>min($stamps),'newest'=>max($stamps),'rows'=>$rows];
}

function cache_write(string $path, array $data) {
    $body = json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    $tmp = $path . '.next';
    if (!$body || file_put_contents($tmp,$body,LOCK_EX)!==strlen($body) || !rename($tmp,$path))
        throw new RuntimeException('Unable to persist snapshot');
}

function market_get(string $dir, callable $collect) {
    if (!is_dir($dir) && !@mkdir($dir,0700) && !is_dir($dir)) throw new RuntimeException('No cache directory');
    $file = $dir.'/snapshot.json'; $attempt = $dir.'/attempt.json';
    $lock = fopen($dir.'/refresh.lock','c');
    if (!$lock) throw new RuntimeException('No lock');
    $owner = flock($lock, LOCK_EX|LOCK_NB);
    try {
        $snapshot = json_decode((string)@file_get_contents($file), true);
        $last = json_decode((string)@file_get_contents($attempt), true);
        $now = time();
        if (!isset($snapshot['rows'],$snapshot['oldest'],$snapshot['collected']) ||
            $snapshot['oldest'] < $now-86400 || $snapshot['collected']>$now+60) $snapshot = null;
        $next = $snapshot ? min($snapshot['collected']+SCAN_TTL,$snapshot['oldest']+SCAN_MAX_AGE) : 0;
        if ($next > $now) return ['state'=>'ready','next'=>$next]+$snapshot;
        if (!$owner) return ['state'=>'updating','next'=>$now+10]+($snapshot ?: []);
        if (($last['time'] ?? 0)>$now-SCAN_BACKOFF && $last['time']<=$now) {
            return ['state'=>'unavailable','next'=>$last['time']+SCAN_BACKOFF]+($snapshot ?: []);
        }
        // Write the attempt first so a timeout cannot trigger a rapid request loop.
        cache_write($attempt,['time'=>$now]);
        try {
            $fresh = $collect();
            if ($snapshot && $fresh['oldest'] < $snapshot['oldest']) throw new RuntimeException('Older snapshot');
            cache_write($file,$fresh);
            return ['state'=>'ready','next'=>min($fresh['collected']+SCAN_TTL,$fresh['oldest']+SCAN_MAX_AGE)]+$fresh;
        } catch (Throwable $e) {
            error_log('G-Labs public scanner: '.$e->getMessage());
            return ['state'=>'unavailable','next'=>$now+SCAN_BACKOFF]+($snapshot ?: []);
        }
    } finally {
        if ($owner) flock($lock,LOCK_UN);
        fclose($lock);
    }
}

if (!defined('GLABS_SCANNER_TEST')) {
    ini_set('display_errors','0');
    header('Content-Type: application/json; charset=UTF-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET',['GET','HEAD'],true)) {
        http_response_code(405); header('Allow: GET, HEAD'); exit;
    }
    try {
        $dir = rtrim(sys_get_temp_dir(),'/\\').'/glabs-crypto-'.substr(hash('sha256',__DIR__),0,18);
        if (is_link($dir) || (is_dir($dir) && function_exists('posix_geteuid') && fileowner($dir)!==posix_geteuid()))
            throw new RuntimeException('Invalid cache owner');
        $response = market_get($dir, static function(){ return market_collect('market_page'); });
    } catch (Throwable $e) {
        error_log('G-Labs scanner storage unavailable');
        $response=['state'=>'unavailable','next'=>time()+SCAN_BACKOFF];
    }
    $response['server']=time();
    if (!isset($response['rows'])) {
        http_response_code($response['state']==='updating'?202:503);
        header('Retry-After: '.max(5,$response['next']-time()));
    }
    echo json_encode($response, JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
}
