package plugin

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/sqlds/v5"
	"github.com/grafana/sqlds/v5/pool"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPoolJWTUsesTheRequestTokenElseTheLatestOfThePool(t *testing.T) {
	p := &clickhousePool{}
	_, err := p.jwt(context.Background())
	require.Error(t, err, "a pool that no request used has no token")

	p.cred.Store("alice-1")
	fromRequest, err := p.jwt(context.WithValue(context.Background(), requestKey{}, request{token: "alice-2"}))
	require.NoError(t, err)
	inBackground, err := p.jwt(context.Background())
	require.NoError(t, err)

	assert.Equal(t, "alice-2", fromRequest)
	assert.Equal(t, "alice-1", inBackground)
}

func TestTimeoutEndsTheOpenOfANewPool(t *testing.T) {
	for _, tt := range []struct {
		name string
		call func(*Datasource) error
	}{
		{"health check", func(d *Datasource) error {
			res, err := d.CheckHealth(context.Background(), &backend.CheckHealthRequest{})
			if err == nil && res.Status != backend.HealthStatusOk {
				err = errors.New(res.Message)
			}
			return err
		}},
		{"query", func(d *Datasource) error {
			resp, err := d.QueryData(context.Background(), &backend.QueryDataRequest{
				Queries: []backend.DataQuery{{RefID: "A", JSON: []byte(`{"rawSql":"SELECT 1"}`)}},
			})
			if err != nil {
				return err
			}
			return resp.Responses["A"].Error
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			d := &Datasource{
				settings:      Settings{QueryTimeout: 1},
				healthMetrics: sqlds.NewMetrics("test", "grafana-clickhouse-datasource", sqlds.EndpointHealth),
			}
			d.pools = pool.New(func(ctx context.Context, _ poolKey) (*clickhousePool, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			}, closePool, pool.Options{})
			defer d.Dispose()

			done := make(chan error, 1)
			go func() { done <- tt.call(d) }()
			select {
			case err := <-done:
				require.Error(t, err)
			case <-time.After(5 * time.Second):
				t.Fatal("the open of a new pool did not end at the timeout")
			}
		})
	}
}

func TestSettingsErrorComesBeforeTheMissingIdentity(t *testing.T) {
	settingsErr := errors.New("could not parse port value")
	d := &Datasource{settings: Settings{OAuthPassThru: true}, settingsErr: settingsErr}

	_, err := d.newRequest(&backend.QueryDataRequest{})

	require.ErrorContains(t, err, settingsErr.Error())
	assert.NotErrorIs(t, err, errNoForwardedIdentity)
}
