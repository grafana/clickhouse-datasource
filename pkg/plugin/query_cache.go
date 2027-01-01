package plugin

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// The query cache and the queries it does not cache.
//
// A query that runs with use_query_cache fails if the cache will not store its
// result: with QUERY_CACHE_USED_WITH_NONDETERMINISTIC_FUNCTIONS if it calls a
// function such as now(), which the time macros render for a relative time
// range, and with QUERY_CACHE_USED_WITH_SYSTEM_TABLE if it reads a system
// table. For each, ClickHouse has a setting that makes it run such a query
// without caching it instead.
//
// The plugin cannot send those settings with every query: a user with
// readonly = 1 may not change a setting, and a server that does not know a
// setting rejects it. So a data source sends one only once the server has
// failed a query with the error the setting is for, and stops if the server
// does not accept it. If the cache then still rejects now(), the data source
// renders relative time ranges as timestamps, as it would with "Use server
// time for relative time ranges" off: the cache accepts those.
//
// Over HTTP the query cache fails a connection before it fails a query: the
// driver starts a connection with a query for the name and the version of the
// server, which the cache will not store. So the data source learns from a
// failed connection as well, and sends what it has learned with the settings
// of the connection, see Clickhouse.openDB. A user who may not change
// settings cannot connect over HTTP with the query cache on, with or without
// the plugin sending anything.

// ClickHouse exception codes.
const (
	codeUnknownSetting             = 115
	codeReadonly                   = 164
	codeSettingConstraintViolation = 452
	codeQueryCacheNondeterministic = 704
	codeQueryCacheSystemTable      = 719
)

const nondeterministicFunctionHandling = "query_cache_nondeterministic_function_handling"

// queryCacheSettings maps an error of the query cache to the setting that
// makes the cache leave such a query alone when it is 'ignore'.
var queryCacheSettings = map[int32]string{
	codeQueryCacheNondeterministic: nondeterministicFunctionHandling,
	codeQueryCacheSystemTable:      "query_cache_system_table_handling",
}

// queryCacheState is what a data source has learned about the query cache of
// its server from the errors of its queries. It lasts as long as the data
// source instance. A nil state learns nothing and changes nothing.
type queryCacheState struct {
	// relative says the data source renders relative time ranges with now().
	relative bool

	mu sync.RWMutex
	// generation counts the changes of the fields below. A query that failed
	// under an older generation is sent again as it is: the change it needs
	// may be the one that happened since.
	generation uint64
	// ignored are the settings of queryCacheSettings the data source sends as 'ignore'.
	ignored map[string]bool
	// denied says the server did not accept such a setting, so none is sent anymore.
	denied bool
	// literal says relative time ranges are rendered as timestamps after all.
	literal bool
}

// current returns the generation of the state.
func (s *queryCacheState) current() uint64 {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.generation
}

// settings returns the settings to send with a query, or nil.
func (s *queryCacheState) settings() clickhouse.Settings {
	if s == nil {
		return nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.ignored) == 0 {
		return nil
	}
	settings := make(clickhouse.Settings, len(s.ignored))
	for name := range s.ignored {
		settings[name] = "ignore"
	}
	return settings
}

// rendersLiteral reports whether relative time ranges are to be rendered as timestamps.
func (s *queryCacheState) rendersLiteral() bool {
	if s == nil {
		return true
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return !s.relative || s.literal
}

// adapt looks at the error of a query that was sent when the state was at
// generation, and reports whether the query is worth sending again: because
// the state has changed since, or because adapt changes it now.
func (s *queryCacheState) adapt(err error, generation uint64) bool {
	if s == nil || err == nil {
		return false
	}
	code := exceptionCode(err)
	setting, fromCache := queryCacheSettings[code]
	refusedSetting := refusedQueryCacheSetting(code, err.Error())
	if !fromCache && refusedSetting == "" {
		return false
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// The server has not been asked for this setting yet: ask, whatever else
	// has changed since the query was sent.
	if fromCache && !s.denied && !s.ignored[setting] {
		if s.ignored == nil {
			s.ignored = map[string]bool{}
		}
		s.ignored[setting] = true
		s.generation++
		backend.Logger.Info("The query cache fails queries it will not cache, asking it to run them without caching",
			"setting", setting, "value", "ignore")
		return true
	}
	if s.generation != generation {
		return true
	}
	switch {
	case refusedSetting != "":
		// Not sent by the plugin: it is one of the data source's custom settings.
		if !s.ignored[refusedSetting] {
			return false
		}
		// The server does not let this user change the setting, or does not know it.
		rejectsNow := s.ignored[nondeterministicFunctionHandling]
		s.ignored, s.denied = nil, true
		backend.Logger.Warn("The server does not accept a query cache setting from this data source, not sending it anymore",
			"setting", refusedSetting, "error", err)
		if rejectsNow && s.relative {
			s.fallBackToTimestamps()
		}
	case code == codeQueryCacheNondeterministic && s.relative && !s.literal:
		s.fallBackToTimestamps()
	default:
		return false
	}
	s.generation++
	return true
}

// fallBackToTimestamps is called with the lock held.
func (s *queryCacheState) fallBackToTimestamps() {
	s.literal = true
	backend.Logger.Warn("The query cache rejects queries that call now() and the data source cannot change that: " +
		"rendering relative time ranges as timestamps. To keep now(), set " + nondeterministicFunctionHandling +
		" to 'ignore' for the user, or turn use_query_cache off")
}

// refusedQueryCacheSetting returns the setting of queryCacheSettings that the
// server refuses to change with this error, or "". The error of another
// setting, such as one of the data source's custom settings, is not the
// plugin's to handle.
func refusedQueryCacheSetting(code int32, message string) string {
	if code != codeReadonly && code != codeUnknownSetting && code != codeSettingConstraintViolation {
		return ""
	}
	for _, name := range queryCacheSettings {
		if strings.Contains(message, name) {
			return name
		}
	}
	return ""
}

// exceptionCodePattern finds the code of a ClickHouse exception in an error
// text: clickhouse-go writes "code: 704, message: ...", and the server writes
// "Code: 704. DB::Exception: ..." into an HTTP response.
var exceptionCodePattern = regexp.MustCompile(`(?i)\bcode: (\d+)`)

// exceptionCode returns the code of the ClickHouse exception err carries, or 0.
func exceptionCode(err error) int32 {
	var exception *clickhouse.Exception
	if errors.As(err, &exception) {
		return exception.Code
	}
	if match := exceptionCodePattern.FindStringSubmatch(err.Error()); match != nil {
		if code, convErr := strconv.ParseInt(match[1], 10, 32); convErr == nil {
			return int32(code)
		}
	}
	return 0
}
